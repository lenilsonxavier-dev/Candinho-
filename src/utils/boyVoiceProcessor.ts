/**
 * Estima a frequência fundamental mediana (F0 em Hz) de amostras PCM 16-bit mono
 * usando YIN simplificado em trechos vozeados.
 */
function estimarF0Mediano(samples: Int16Array, sampleRate: number): number {
  const win = Math.max(256, Math.round(sampleRate * 0.036));
  const half = Math.floor(win / 2);
  const minTau = Math.max(2, Math.floor(sampleRate / 420));
  const maxTau = Math.min(half - 1, Math.floor(sampleRate / 75));
  if (maxTau <= minTau || samples.length < win) return 0;

  const step = Math.max(half, Math.floor(samples.length / 45));
  const f0s: number[] = [];

  for (let start = 0; start + win < samples.length; start += step) {
    let energy = 0;
    for (let i = 0; i < win; i++) {
      const s = samples[start + i] / 32768;
      energy += s * s;
    }
    if (Math.sqrt(energy / win) < 0.03) continue;

    const d = new Float32Array(maxTau + 1);
    let runningSum = 0;
    let bestTau = -1;

    for (let tau = 1; tau <= maxTau; tau++) {
      let sum = 0;
      for (let j = 0; j < half; j += 2) {
        const diff = (samples[start + j] - samples[start + j + tau]) / 32768;
        sum += diff * diff;
      }
      d[tau] = sum;
      runningSum += sum;
      const cmnd = runningSum > 0 ? (d[tau] * tau) / runningSum : 1;
      if (tau >= minTau && cmnd < 0.16) {
        bestTau = tau;
        break;
      }
    }

    if (bestTau > 0) {
      f0s.push(sampleRate / bestTau);
    }
  }

  if (f0s.length === 0) return 0;
  f0s.sort((a, b) => a - b);
  return f0s[Math.floor(f0s.length / 2)];
}

/**
 * Ajusta um arquivo WAV (PCM 16-bit mono) para soar como uma voz infantil masculina
 * (~9 anos, ~225–245 Hz) preservando a velocidade natural da fala usando WSOLA + reamostragem.
 *
 * Se o áudio retornado pelo modelo já estiver na faixa natural de menino (>= 200 Hz),
 * retorna o WAV original sem alterações para preservar máxima naturalidade.
 */
export function transformarWavParaVozMenino(
  wavBuffer: Buffer,
  targetBoyHz = 232
): Buffer {
  if (
    wavBuffer.length < 44 ||
    wavBuffer.toString("ascii", 0, 4) !== "RIFF" ||
    wavBuffer.toString("ascii", 8, 12) !== "WAVE"
  ) {
    return wavBuffer;
  }

  let offset = 12;
  let audioFormat = 1;
  let numChannels = 1;
  let sampleRate = 24000;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= wavBuffer.length) {
    const chunkId = wavBuffer.toString("ascii", offset, offset + 4);
    const chunkSize = wavBuffer.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;

    if (chunkId === "fmt " && bodyStart + 16 <= wavBuffer.length) {
      audioFormat = wavBuffer.readUInt16LE(bodyStart);
      numChannels = wavBuffer.readUInt16LE(bodyStart + 2);
      sampleRate = wavBuffer.readUInt32LE(bodyStart + 4);
      bitsPerSample = wavBuffer.readUInt16LE(bodyStart + 14);
    } else if (chunkId === "data") {
      dataOffset = bodyStart;
      dataSize = Math.min(chunkSize, wavBuffer.length - bodyStart);
      break;
    }

    offset = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (
    audioFormat !== 1 ||
    numChannels !== 1 ||
    bitsPerSample !== 16 ||
    dataOffset < 0 ||
    dataSize < 2048
  ) {
    return wavBuffer;
  }

  const numSamples = Math.floor(dataSize / 2);
  const input = new Int16Array(numSamples);
  for (let i = 0; i < numSamples; i++) {
    input[i] = wavBuffer.readInt16LE(dataOffset + i * 2);
  }

  // Verifica o pitch atual para não super-agudizar se já estiver em timbre infantil
  const currentF0 = estimarF0Mediano(input, sampleRate);
  if (currentF0 >= 200) {
    return wavBuffer;
  }

  const rawFactor = currentF0 > 80 ? targetBoyHz / currentF0 : 1.32;
  const pitchFactor = Math.max(1.08, Math.min(1.48, rawFactor));

  // Passo 1: Time-stretch WSOLA pelo fator pitchFactor
  const stretchedLen = Math.round(numSamples * pitchFactor);
  const stretched = new Float32Array(stretchedLen);

  const winSize = Math.max(480, Math.round(sampleRate * 0.036));
  const overlap = Math.round(winSize * 0.25);
  const synHop = winSize - overlap;
  const searchRadius = Math.round(sampleRate * 0.012);

  const firstLen = Math.min(winSize, numSamples, stretchedLen);
  for (let i = 0; i < firstLen; i++) {
    stretched[i] = input[i];
  }

  let outPos = synHop;
  let prevInEnd = winSize;

  while (outPos + winSize < stretchedLen) {
    const targetInPos = Math.round(outPos / pitchFactor);
    const naturalInPos = prevInEnd - overlap;

    const minCand = Math.max(0, targetInPos - searchRadius);
    const maxCand = Math.min(numSamples - winSize - 1, targetInPos + searchRadius);

    let bestInPos = Math.max(0, Math.min(numSamples - winSize - 1, naturalInPos));
    if (maxCand >= minCand) {
      let bestSad = Infinity;
      for (let cand = minCand; cand <= maxCand; cand += 2) {
        let sad = 0;
        for (let j = 0; j < overlap; j += 2) {
          const diff = stretched[outPos + j] - input[cand + j];
          sad += diff < 0 ? -diff : diff;
          if (sad >= bestSad) break;
        }
        if (sad < bestSad) {
          bestSad = sad;
          bestInPos = cand;
        }
      }
    }

    for (let j = 0; j < overlap; j++) {
      const alpha = 0.5 * (1 - Math.cos((Math.PI * j) / overlap));
      stretched[outPos + j] =
        stretched[outPos + j] * (1 - alpha) + input[bestInPos + j] * alpha;
    }

    for (let j = overlap; j < winSize; j++) {
      stretched[outPos + j] = input[bestInPos + j];
    }

    prevInEnd = bestInPos + winSize;
    outPos += synHop;
  }

  // Passo 2: Reamostra de volta para duração 1.0x
  const outputWav = Buffer.alloc(44 + numSamples * 2);
  outputWav.write("RIFF", 0, 4, "ascii");
  outputWav.writeUInt32LE(36 + numSamples * 2, 4);
  outputWav.write("WAVE", 8, 4, "ascii");
  outputWav.write("fmt ", 12, 4, "ascii");
  outputWav.writeUInt32LE(16, 16);
  outputWav.writeUInt16LE(1, 20);
  outputWav.writeUInt16LE(1, 22);
  outputWav.writeUInt32LE(sampleRate, 24);
  outputWav.writeUInt32LE(sampleRate * 2, 28);
  outputWav.writeUInt16LE(2, 32);
  outputWav.writeUInt16LE(16, 34);
  outputWav.write("data", 36, 4, "ascii");
  outputWav.writeUInt32LE(numSamples * 2, 40);

  const scale = (stretchedLen - 1) / Math.max(1, numSamples - 1);
  for (let i = 0; i < numSamples; i++) {
    const pos = i * scale;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = stretched[idx] ?? 0;
    const s1 = stretched[Math.min(idx + 1, stretchedLen - 1)] ?? s0;
    const sample = Math.max(-32768, Math.min(32767, Math.round(s0 + (s1 - s0) * frac)));
    outputWav.writeInt16LE(sample, 44 + i * 2);
  }

  return outputWav;
}
