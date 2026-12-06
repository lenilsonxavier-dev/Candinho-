import express, { Request, Response } from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI } from "@google/genai";
import { EdgeTTS, Constants } from "@andresaya/edge-tts";
import { bibliotecaCultural } from "./src/data/bibliotecaCultural.js";
import { resolverMensagemLocalmente, sugerirTemasAlternativos, extrairNome, normalizarTexto } from "./src/utils/conversationalEngine.js";
import { BANCO_ESTADOS_BRASIL } from "./src/data/estadosBrasilCultural.js";

const app = express();
const PORT = 3000;

app.use(express.json({ limit: "15mb" }));
app.use(express.urlencoded({ extended: true, limit: "15mb" }));

// Initialize Gemini Client
const apiKey = process.env.GEMINI_API_KEY || "";
const ai = apiKey
  ? new GoogleGenAI({
      apiKey: apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    })
  : null;

// Dedicated v1beta Gemini client for speechMetadata / speechConfig (TTS)
const ttsAi = apiKey
  ? new GoogleGenAI({
      apiKey: apiKey,
      apiVersion: "v1beta",
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    })
  : null;

const GITHUB_BASE = "https://raw.githubusercontent.com/lenilsonxavier-dev/Candinho2.0/main/data/";
let bibliotecaCache: any = null;

// Carrega os dados do GitHub para somar com a biblioteca local
async function carregarBiblioteca() {
  if (bibliotecaCache) return bibliotecaCache;
  try {
    const res = await fetch(`${GITHUB_BASE}bibliotecaCultural.json`);
    const libGitHub = res.ok ? await res.json() : {};
    bibliotecaCache = { ...libGitHub, ...bibliotecaCultural };
  } catch (e) {
    console.warn("Could not fetch remote library from GitHub, falling back to local:", e);
    bibliotecaCache = bibliotecaCultural;
  }
  return bibliotecaCache;
}

// --- BUSCA NO PEXELS (FALLBACK) ---
async function buscarNoPexels(termo: string) {
  const pexelsKey = process.env.PEXELS_API_KEY;
  if (!pexelsKey) return null;
  try {
    const url = `https://api.pexels.com/v1/search?query=${encodeURIComponent(termo + " painting art")}&per_page=1&orientation=square`;
    const res = await fetch(url, {
      headers: { Authorization: pexelsKey }
    });
    if (res.ok) {
      const data: any = await res.json();
      if (data.photos && data.photos.length > 0) {
        const photo = data.photos[0];
        return {
          imagemUrl: photo.src.medium,
          titulo: `Arte de ${termo}`,
          credito: `${photo.photographer} / Pexels`
        };
      }
    }
  } catch (e) {
    console.error("Erro Pexels:", e);
  }
  return null;
}

// --- BUSCA NA WIKIMEDIA (ORDEM 1 DOS MUSEUS) ---
export async function buscarWikimedia(artistaNome: string) {
  try {
    if (!artistaNome) return null;

    const userAgent = "CandinhoArtApp/2.0 (lenilsonxavier@gmail.com; educational art app)";

    // 1. Tentar primeiro busca com "painting" para focar em pinturas
    let termoBusca = `${artistaNome} painting`;
    let url = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(termoBusca)}&gsrnamespace=6&prop=imageinfo&iiprop=url|mime|mediatype|extmetadata&format=json&origin=*`;

    let res = await fetch(url, { headers: { "User-Agent": userAgent } });
    let data: any = await res.json();

    let pages = Object.values(data.query?.pages || {});

    // Se não encontrou, tenta a busca genérica com o nome puro
    if (pages.length === 0) {
      termoBusca = artistaNome;
      url = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(termoBusca)}&gsrnamespace=6&prop=imageinfo&iiprop=url|mime|mediatype|extmetadata&format=json&origin=*`;
      res = await fetch(url, { headers: { "User-Agent": userAgent } });
      data = await res.json();
      pages = Object.values(data.query?.pages || {});
    }

    if (!pages.length) return null;

    // Filtra para garantir que seja uma imagem válida (evitando áudios, PDFs, etc.)
    const imagensValidas = pages.filter((p: any) => {
      if (!p.imageinfo || !p.imageinfo[0]) return false;
      const info = p.imageinfo[0];
      const mime = (info.mime || "").toLowerCase();
      const media = (info.mediatype || "").toUpperCase();
      return (media === "BITMAP" || media === "DRAWING") &&
             (mime.includes("jpeg") || mime.includes("jpg") || mime.includes("png") || mime.includes("webp"));
    });

    const imagemPage: any = imagensValidas.length > 0 ? imagensValidas[0] : pages[0];
    const info = imagemPage.imageinfo?.[0];
    if (!info || !info.url) return null;

    let credito = "Wikimedia Commons";
    if (info.extmetadata) {
      if (info.extmetadata.Artist?.value) {
        credito = info.extmetadata.Artist.value.replace(/<[^>]*>/g, "").trim();
      } else if (info.extmetadata.Credit?.value) {
        credito = info.extmetadata.Credit.value.replace(/<[^>]*>/g, "").trim();
      }
    }
    if (credito.length > 50) {
      credito = credito.substring(0, 47) + "...";
    }

    let titleRaw = imagemPage.title || "File:Obra";
    let tituloOriginal = titleRaw.replace("File:", "").split(".")[0];
    let titulo = decodeURIComponent(tituloOriginal).replace(/_/g, " ");

    return {
      imagemUrl: info.url,
      titulo: titulo || "Obra de arte",
      credito: credito || "Wikimedia Commons"
    };
  } catch (error) {
    console.error("Erro buscarWikimedia:", error);
    return null;
  }
}

// --- IMAGENS GARANTIDAS DE ALTA QUALIDADE PARA ARTISTAS ---
const ARTISTS_GUARANTEED_IMAGES: Record<string, { imagemUrl: string; titulo: string; credito: string } | { imagemUrl: string; titulo: string; credito: string }[]> = {
  vincent_van_gogh: {
    imagemUrl: "https://i.imgur.com/V0qviLK.jpg",
    titulo: "A Noite Estrelada",
    credito: "Vincent van Gogh"
  },
  pablo_picasso: {
    imagemUrl: "https://i.imgur.com/Ie9Nmjv.jpeg",
    titulo: "Auto-retrato de Picasso",
    credito: "Pablo Picasso"
  },
  leonardo_da_vinci: {
    imagemUrl: "https://i.imgur.com/4gNICnX.jpeg",
    titulo: "Mona Lisa",
    credito: "Leonardo da Vinci"
  },
  claude_monet: {
    imagemUrl: "https://i.imgur.com/M2ox2Sa.jpeg",
    titulo: "Lago de Lírios d'Água",
    credito: "Claude Monet"
  },
  tarsila: {
    imagemUrl: "https://i.imgur.com/y6dYEau.jpg",
    titulo: "Abaporu (1928)",
    credito: "Tarsila do Amaral"
  },
  portinari: {
    imagemUrl: "https://i.imgur.com/8DIvcRC.jpg",
    titulo: "Cândido Portinari (Retrato)",
    credito: "Cândido Portinari"
  },
  salvador_dali: {
    imagemUrl: "https://i.imgur.com/9HjrQgD.jpeg",
    titulo: "A Persistência da Memória",
    credito: "Salvador Dalí"
  },
  fridakahlo: {
    imagemUrl: "https://i.imgur.com/kKoUCO0.jpeg",
    titulo: "Frida Kahlo (Auto-retrato)",
    credito: "Frida Kahlo"
  },
  frida_kahlo: {
    imagemUrl: "https://i.imgur.com/kKoUCO0.jpeg",
    titulo: "Frida Kahlo (Auto-retrato)",
    credito: "Frida Kahlo"
  },
  almeida_junior: {
    imagemUrl: "https://i.imgur.com/lOQ142t.jpeg",
    titulo: "Caipira Picando Fumo",
    credito: "Almeida Júnior"
  },
  aua_mendes: {
    imagemUrl: "https://i.imgur.com/WYHe4ES.png",
    titulo: "Obra de Auá Mendes",
    credito: "Auá Mendes"
  },
  victor_meirelles: {
    imagemUrl: "https://i.imgur.com/UuUcxTI.jpeg",
    titulo: "Batalha dos Guararapes",
    credito: "Victor Meirelles"
  },
  adriana_varejao: {
    imagemUrl: "https://upload.wikimedia.org/wikipedia/commons/2/29/Inhotim_-_Adriana_Varej%C3%A3o.jpg",
    titulo: "Varal (Instalação de Azulejos no Pavilhão Adriana Varejão em Inhotim)",
    credito: "Adriana Varejão"
  },
  paul_klee: {
    imagemUrl: "https://i.imgur.com/5XqkLGP.jpeg",
    titulo: "Senecio",
    credito: "Paul Klee"
  },
  kandinsky: {
    imagemUrl: "https://i.imgur.com/nQtTIFw.jpeg",
    titulo: "Obra abstrata de Wassily Kandinsky",
    credito: "Wassily Kandinsky"
  },
  pedro_americo: {
    imagemUrl: "https://i.imgur.com/DqvcMzT.jpeg",
    titulo: "Independência ou Morte",
    credito: "Pedro Américo"
  },
  magritte: {
    imagemUrl: "https://i.imgur.com/6k2E9xw.png",
    titulo: "A Traição das Imagens",
    credito: "René Magritte"
  },
  daiara_tukano: {
    imagemUrl: "https://i.imgur.com/K7LshrR.jpeg",
    titulo: "Daiara Tukano",
    credito: "Wikimedia Commons"
  },
  paul_cezanne: {
    imagemUrl: "https://i.imgur.com/76oTs3Y.jpeg",
    titulo: "Os Jogadores de Cartas / Prato de Maçãs",
    credito: "Paul Cézanne"
  },
  raphael: {
    imagemUrl: "https://i.imgur.com/dQfpGnt.jpeg",
    titulo: "A Escola de Atenas",
    credito: "Raphael Sanzio"
  },
  gustav_klimt: {
    imagemUrl: "https://i.imgur.com/O4bN5yR.jpeg",
    titulo: "O Beijo",
    credito: "Gustav Klimt"
  },
  o_grito: {
    imagemUrl: "https://i.imgur.com/Rm1sgLg.jpeg",
    titulo: "O Grito",
    credito: "Edvard Munch"
  },
  degas: {
    imagemUrl: "https://i.imgur.com/wnJMDAO.jpeg",
    titulo: "A Classe de Dança",
    credito: "Edgar Degas"
  },
  di_cavalcanti: {
    imagemUrl: "https://i.imgur.com/y2bIl3C.jpeg",
    titulo: "As Cinco Moças de Guaratinguetá",
    credito: "Di Cavalcanti"
  },
  donatello: {
    imagemUrl: "https://i.imgur.com/kQ6cTVn.jpeg",
    titulo: "David (Escultura em bronze)",
    credito: "Donatello"
  },
  yayoi_kusama: {
    imagemUrl: "https://i.imgur.com/bPnsLsc.jpeg",
    titulo: "Ponto Infinito / Sala de Espelhos",
    credito: "Yayoi Kusama"
  },
  jaider_esbell: {
    imagemUrl: "https://i.imgur.com/xgQ4zaO.jpeg",
    titulo: "Cosmologia Makuxi",
    credito: "Jaider Esbell"
  },
  chagall: {
    imagemUrl: "https://i.imgur.com/DshJfTG.jpeg",
    titulo: "Eu e a Aldeia",
    credito: "Marc Chagall"
  },
  duchamp: {
    imagemUrl: "https://i.imgur.com/lWLyQDa.jpeg",
    titulo: "A Fonte",
    credito: "Marcel Duchamp"
  },
  matisse: {
    imagemUrl: "https://i.imgur.com/HuQoofw.jpeg",
    titulo: "A Dança",
    credito: "Henri Matisse"
  },
  vik_muniz: {
    imagemUrl: "https://i.imgur.com/S8PEvsX.jpeg",
    titulo: "Vik Muniz - Retrato com materiais recicláveis",
    credito: "Vik Muniz"
  },
  michelangelo: {
    imagemUrl: "https://i.imgur.com/5pUkwMB.jpeg",
    titulo: "A Criação de Adão",
    credito: "Michelangelo Buonarroti"
  },
  gauguin: {
    imagemUrl: "https://i.imgur.com/udgstNF.jpeg",
    titulo: "De Onde Viemos? Quem Somos? Para Onde Vamos?",
    credito: "Paul Gauguin"
  },
  goya: {
    imagemUrl: "https://i.imgur.com/8WlovoC.jpeg",
    titulo: "O Três de Maio de 1808",
    credito: "Francisco de Goya"
  },
  renoir: {
    imagemUrl: "https://i.imgur.com/jX0irGW.jpeg",
    titulo: "O Baile no Moulin de la Galette",
    credito: "Pierre-Auguste Renoir"
  },
  rembrandt: {
    imagemUrl: "https://i.imgur.com/pvqxSJq.jpeg",
    titulo: "A Ronda Noturna",
    credito: "Rembrandt van Rijn"
  },
  silvana_mendes: {
    imagemUrl: "https://i.imgur.com/2PpjDBb.jpeg",
    titulo: "Obra de Silvana Mendes",
    credito: "Silvana Mendes"
  },
  madalena_reinbolt: {
    imagemUrl: "https://i.imgur.com/aCJ087A.jpeg",
    titulo: "Madalena dos Santos Reinbolt",
    credito: "Madalena dos Santos Reinbolt"
  },
  arjan_martins: {
    imagemUrl: "https://i.imgur.com/qQnFyUc.jpeg",
    titulo: "Obra de Arjan Martins",
    credito: "Arjan Martins"
  },
  maxwell_alexandre: {
    imagemUrl: "https://i.imgur.com/UbmbG5U.jpeg",
    titulo: "Obra de Maxwell Alexandre",
    credito: "Maxwell Alexandre"
  },
  rosana_paulino: {
    imagemUrl: "https://i.imgur.com/fZRSRnd.jpeg",
    titulo: "Obra de Rosana Paulino",
    credito: "Rosana Paulino"
  },
  eduardo_kobra: {
    imagemUrl: "https://i.imgur.com/ZaO8F4u.jpeg",
    titulo: "Mural de Eduardo Kobra",
    credito: "Eduardo Kobra"
  },
  os_gemeos: {
    imagemUrl: "https://i.imgur.com/jDf8dcd.jpeg",
    titulo: "Mural de Os Gêmeos",
    credito: "Os Gêmeos"
  },
  romero_britto: {
    imagemUrl: "https://i.imgur.com/nAIOLBB.jpg",
    titulo: "A Splash of Love",
    credito: "Romero Britto"
  },
  helio_oiticica: {
    imagemUrl: "https://i.imgur.com/dntJxrC.jpeg",
    titulo: "Metaesquema Nº 244",
    credito: "Hélio Oiticica"
  },
  ivan_cruz: {
    imagemUrl: "https://i.imgur.com/EVd2Kx6.jpg",
    titulo: "Brincadeiras de Criança",
    credito: "Ivan Cruz"
  },
  alfredo_volpi: {
    imagemUrl: "https://i.imgur.com/L2D835h.jpeg",
    titulo: "Bandeirinhas",
    credito: "Alfredo Volpi"
  },
  djanira: {
    imagemUrl: "https://i.imgur.com/9akQOju.jpeg",
    titulo: "Trabalhadores / Cenas do Cotidiano",
    credito: "Djanira Motta e Silva"
  },
  georgina_de_albuquerque: {
    imagemUrl: "https://i.imgur.com/Uz9RvpD.jpeg",
    titulo: "Sessão do Conselho de Estado",
    credito: "Georgina de Albuquerque"
  },
  arthur_bispo_do_rosario: {
    imagemUrl: "https://i.imgur.com/jHweTgn.jpeg",
    titulo: "Arthur Bispo do Rosário",
    credito: "Arthur Bispo do Rosário"
  },
  heitor_dos_prazeres: {
    imagemUrl: "https://i.imgur.com/9uwc2v9.jpeg",
    titulo: "Heitor dos Prazeres - Roda de Samba",
    credito: "Heitor dos Prazeres"
  },
  carybe: {
    imagemUrl: "https://i.imgur.com/nfSAuTr.jpeg",
    titulo: "Carybé - Arte e Capoeira",
    credito: "Carybé"
  },
  joan_miro: {
    imagemUrl: "https://i.imgur.com/DUWOyat.jpeg",
    titulo: "O Ouro do Azul / Pintura de Miró",
    credito: "Joan Miró"
  },
  carolina_maria_de_jesus: {
    imagemUrl: "https://i.imgur.com/62oSyRt.jpeg",
    titulo: "Carolina Maria de Jesus (Retrato)",
    credito: "Wikimedia Commons / Arquivo Público do Estado de São Paulo"
  },
  ailton_krenak: {
    imagemUrl: "https://i.imgur.com/Wtl1cy1.jpeg",
    titulo: "Ailton Krenak (Retrato)",
    credito: "Wikimedia Commons / Fonte Wikipedia"
  },
  auritha_tabajara: {
    imagemUrl: "https://i.imgur.com/mumlZ4K.jpeg",
    titulo: "Auritha Tabajara (Retrato)",
    credito: "Wikimedia Commons / Fonte Wikipedia"
  },
  conceicao_evaristo: {
    imagemUrl: "https://i.imgur.com/9pTMeII.jpeg",
    titulo: "Conceição Evaristo (Retrato)",
    credito: "Wikimedia Commons / Fonte Wikipedia"
  },
  daniel_munduruku: {
    imagemUrl: "https://i.imgur.com/cl4wQV1.jpeg",
    titulo: "Daniel Munduruku (Retrato)",
    credito: "Wikimedia Commons / Fonte Wikipedia"
  },
  davi_kopenawa: {
    imagemUrl: "https://i.imgur.com/ZYsFmmb.jpeg",
    titulo: "Davi Kopenawa (Retrato)",
    credito: "Wikimedia Commons / Fonte Wikipedia"
  },
  djamila_ribeiro: {
    imagemUrl: "https://i.imgur.com/SYGuxF3.jpeg",
    titulo: "Djamila Ribeiro (Retrato)",
    credito: "Wikimedia Commons / Fonte Wikipedia"
  },
  eliane_potiguara: {
    imagemUrl: "https://i.imgur.com/j38A1jG.jpeg",
    titulo: "Eliane Potiguara (Retrato)",
    credito: "Wikimedia Commons / Fonte Wikipedia"
  },
  graca_grauna: {
    imagemUrl: "https://i.imgur.com/6WXunkG.jpeg",
    titulo: "Graça Graúna (Retrato)",
    credito: "Wikimedia Commons / Fonte Wikipedia"
  },
  itamar_vieira_junior: {
    imagemUrl: "https://i.imgur.com/GfsMbQh.jpeg",
    titulo: "Itamar Vieira Jr. (Retrato)",
    credito: "Wikimedia Commons / Fonte Wikipedia"
  },
  jarid_arraes: {
    imagemUrl: "https://i.imgur.com/mRn97Dy.jpeg",
    titulo: "Jarid Arraes (Retrato)",
    credito: "Wikimedia Commons / Fonte Wikipedia"
  },
  julie_dorrico: {
    imagemUrl: "https://i.imgur.com/TSToVor.jpeg",
    titulo: "Julie Dorrico (Retrato)",
    credito: "Wikimedia Commons / Fonte Wikipedia"
  },
  kaka_wera_jeicupe: {
    imagemUrl: "https://i.imgur.com/sHTg65V.jpeg",
    titulo: "Kaká Werá (Retrato)",
    credito: "Wikimedia Commons / Fonte Wikipedia"
  },
  lima_barreto: {
    imagemUrl: "https://i.imgur.com/9iGjvu1.jpeg",
    titulo: "Lima Barreto (Retrato)",
    credito: "Wikimedia Commons / Fonte Wikipedia"
  },
  machado_de_assis: {
    imagemUrl: "https://i.imgur.com/3vlMpK6.jpeg",
    titulo: "Machado de Assis (Retrato)",
    credito: "Wikimedia Commons / Fonte Wikipedia"
  },
  marcia_kambeba: {
    imagemUrl: "https://i.imgur.com/nPKqxVk.jpeg",
    titulo: "Márcia Kambeba (Retrato)",
    credito: "Wikimedia Commons / Fonte Wikipedia"
  },
  maria_firmina_dos_reis: {
    imagemUrl: "https://i.imgur.com/kYsLktz.jpeg",
    titulo: "Maria Firmina dos Reis (Retrato)",
    credito: "Wikimedia Commons / Fonte Wikipedia"
  },
  olivio_jekupe: {
    imagemUrl: "https://i.imgur.com/yZFIvN2.jpeg",
    titulo: "Olívio Jekupe (Retrato)",
    credito: "Wikimedia Commons / Fonte Wikipedia"
  },
  caboclinho: {
    imagemUrl: "https://i.imgur.com/H36yCWI.jpg",
    titulo: "Dança dos Caboclinhos",
    credito: "Wikimedia Commons"
  },
  tango: {
    imagemUrl: "https://i.imgur.com/S2eEbmj.jpeg",
    titulo: "Dançando Tango",
    credito: "Wikimedia Commons"
  },
  salsa: {
    imagemUrl: "https://i.imgur.com/KNsG8wH.jpeg",
    titulo: "Dançando Salsa",
    credito: "Wikimedia Commons"
  },
  valsa: {
    imagemUrl: "https://i.imgur.com/6hxKnNJ.jpeg",
    titulo: "Dançando Valsa",
    credito: "Wikimedia Commons"
  },
  rock: {
    imagemUrl: "https://i.imgur.com/7SdA0k3.jpeg",
    titulo: "Alegria do Rock",
    credito: "Wikimedia Commons"
  },
  jongo: {
    imagemUrl: "https://i.imgur.com/MMPXy3l.jpeg",
    titulo: "Dançando Jongo",
    credito: "Wikimedia Commons"
  },
  congada: {
    imagemUrl: "https://i.imgur.com/SZqtIoj.jpeg",
    titulo: "Festa da Congada",
    credito: "Wikimedia Commons"
  },
  coco_pernambucano: {
    imagemUrl: "https://i.imgur.com/7OAUdNp.jpeg",
    titulo: "Dançando o Coco Pernambucano",
    credito: "Wikimedia Commons"
  },
  ciranda: {
    imagemUrl: "https://i.imgur.com/zIlLJGr.png",
    titulo: "Roda de Ciranda",
    credito: "Wikimedia Commons"
  },
  hip_hop: {
    imagemUrl: "https://i.imgur.com/B58RbYS.jpeg",
    titulo: "Dançando Hip Hop",
    credito: "Wikimedia Commons"
  },
  funk: {
    imagemUrl: "https://i.imgur.com/pTTr7cm.jpeg",
    titulo: "Dança Funk",
    credito: "Wikimedia Commons"
  },
  frevo: {
    imagemUrl: "https://i.imgur.com/ZvsUU43.png",
    titulo: "Dançando Frevo com Sombrinha",
    credito: "Wikimedia Commons"
  },
  fandango: {
    imagemUrl: "https://i.imgur.com/jFjNeOU.jpeg",
    titulo: "Dançando Fandango",
    credito: "Wikimedia Commons"
  },
  danca_de_salao: {
    imagemUrl: "https://i.imgur.com/hNTTLUl.jpeg",
    titulo: "Dança de Salão",
    credito: "Wikimedia Commons"
  },
  danca_contemporanea: {
    imagemUrl: "https://i.imgur.com/viD0O3q.jpeg",
    titulo: "Dança Contemporânea",
    credito: "Wikimedia Commons"
  },
  danca_classica: {
    imagemUrl: "https://i.imgur.com/e5uLrzE.jpeg",
    titulo: "Dança Clássica",
    credito: "Wikimedia Commons"
  },
  cavalo_marinho: {
    imagemUrl: "https://i.imgur.com/cVro96g.jpeg",
    titulo: "Festa do Cavalo Marinho",
    credito: "Wikimedia Commons"
  },
  catira: {
    imagemUrl: "https://i.imgur.com/M6wTWYU.jpeg",
    titulo: "Dançando Catira",
    credito: "Wikimedia Commons"
  },
  carimbo: {
    imagemUrl: "https://i.imgur.com/rjujUdi.jpeg",
    titulo: "Dançando Carimbó",
    credito: "Wikimedia Commons"
  },
  bale: {
    imagemUrl: "https://i.imgur.com/pp0VUB5.jpeg",
    titulo: "Dançando Balé",
    credito: "Wikimedia Commons"
  },
  arte_indigena: {
    imagemUrl: "https://i.imgur.com/mxBlvdv.jpeg",
    titulo: "Arte Indígena Brasileira",
    credito: "Wikimedia Commons"
  },
  arte_africana: {
    imagemUrl: "https://i.imgur.com/TIWhZhH.jpeg",
    titulo: "Arte Africana",
    credito: "Wikimedia Commons"
  },
  samba: {
    imagemUrl: "https://i.imgur.com/BS3t0kL.jpeg",
    titulo: "Samba de Roda do Recôncavo - Bahia",
    credito: "Wikimedia Commons"
  },
  danca_samba: {
    imagemUrl: "https://i.imgur.com/BS3t0kL.jpeg",
    titulo: "Samba de Roda do Recôncavo - Bahia",
    credito: "Wikimedia Commons"
  },
  samba_de_roda: {
    imagemUrl: "https://i.imgur.com/BS3t0kL.jpeg",
    titulo: "Samba de Roda do Recôncavo - Bahia",
    credito: "Wikimedia Commons"
  },
  maculele: {
    imagemUrl: "https://i.imgur.com/fUVspkz.jpeg",
    titulo: "Maculelê: dança, ritmo e tradição afro-brasileira",
    credito: "Wikimedia Commons"
  },
  danca_maculele: {
    imagemUrl: "https://i.imgur.com/fUVspkz.jpeg",
    titulo: "Maculelê: dança, ritmo e tradição afro-brasileira",
    credito: "Wikimedia Commons"
  },
  maracatu: {
    imagemUrl: "https://i.imgur.com/h4rxUqE.jpeg",
    titulo: "Maracatu: música, dança e tradição pernambucana",
    credito: "Wikimedia Commons"
  },
  danca_maracatu: {
    imagemUrl: "https://i.imgur.com/h4rxUqE.jpeg",
    titulo: "Maracatu: música, dança e tradição pernambucana",
    credito: "Wikimedia Commons"
  },
  danca_brasil: {
    imagemUrl: "https://i.imgur.com/CVHkdCZ.jpg",
    titulo: "Dança Tradicional no Brasil",
    credito: "Wikimedia Commons"
  },
  desenho_brasil: {
    imagemUrl: "https://i.imgur.com/KSd4nHC.jpg",
    titulo: "Desenho na História do Brasil",
    credito: "Wikimedia Commons"
  },
  teatro: {
    imagemUrl: "https://i.imgur.com/JHzxAbj.jpg",
    titulo: "Teatro Municipal de São Paulo",
    credito: "Teatro Municipal de São Paulo"
  },
  teatro_historia: {
    imagemUrl: "https://i.imgur.com/3di4jIS.jpeg",
    titulo: "História do Teatro",
    credito: "Wikimedia Commons"
  },
  cor: {
    imagemUrl: "https://i.imgur.com/eOgA02Z.jpeg",
    titulo: "Definição de Cor",
    credito: "Elementos da Linguagem Visual"
  },
  circulo_cromatico: {
    imagemUrl: "https://i.imgur.com/mn14yvw.jpeg",
    titulo: "Círculo Cromático",
    credito: "Guia das Cores e Harmonia Visual"
  },
  espaco: {
    imagemUrl: "https://i.imgur.com/6VvC7Yl.jpeg",
    titulo: "Definição de Espaço",
    credito: "Elementos da Linguagem Visual"
  },
  forma: {
    imagemUrl: "https://i.imgur.com/EFluxXS.jpeg",
    titulo: "Definição de Forma",
    credito: "Elementos da Linguagem Visual"
  },
  ponto: {
    imagemUrl: "https://i.imgur.com/6VAqeIv.jpeg",
    titulo: "Definição de Ponto",
    credito: "Elementos da Linguagem Visual"
  },
  textura: {
    imagemUrl: "https://i.imgur.com/uxnJNbl.jpeg",
    titulo: "Definição de Textura",
    credito: "Elementos da Linguagem Visual"
  },
  luz: {
    imagemUrl: "https://i.imgur.com/IkFuERR.jpeg",
    titulo: "Definição de Luz",
    credito: "Elementos da Linguagem Visual"
  },
  alegria: [
    {
      imagemUrl: "https://i.imgur.com/1S8gq7c.jpeg",
      titulo: "Expressão de Alegria",
      credito: "Wikimedia Commons"
    },
    {
      imagemUrl: "https://i.imgur.com/ExHb40M.jpeg",
      titulo: "Expressão de Alegria",
      credito: "Wikimedia Commons"
    }
  ],
  angustia: [
    {
      imagemUrl: "https://i.imgur.com/MhBc6cq.jpeg",
      titulo: "Expressão de Angústia",
      credito: "Wikimedia Commons"
    },
    {
      imagemUrl: "https://i.imgur.com/J0iqMPv.jpeg",
      titulo: "Expressão de Angústia",
      credito: "Wikimedia Commons"
    }
  ],
  tristeza: [
    {
      imagemUrl: "https://i.imgur.com/nniw2ev.jpeg",
      titulo: "Expressão de Tristeza",
      credito: "Wikimedia Commons"
    },
    {
      imagemUrl: "https://i.imgur.com/GBeHl0x.jpeg",
      titulo: "Expressão de Melancolia",
      credito: "Wikimedia Commons"
    }
  ],
  raiva: [
    {
      imagemUrl: "https://i.imgur.com/GBeHl0x.jpeg",
      titulo: "Expressão de Raiva",
      credito: "Wikimedia Commons"
    },
    {
      imagemUrl: "https://i.imgur.com/KYuqxFk.jpeg",
      titulo: "Expressão de Raiva",
      credito: "Wikimedia Commons"
    }
  ],
  tedio: [
    {
      imagemUrl: "https://i.imgur.com/oVUvDT8.jpeg",
      titulo: "Expressão de Tédio",
      credito: "Wikimedia Commons"
    },
    {
      imagemUrl: "https://i.imgur.com/pOiLRAd.jpeg",
      titulo: "Expressão de Tédio",
      credito: "Wikimedia Commons"
    }
  ],
  modernismo: {
    imagemUrl: "https://i.imgur.com/M7lSaXM.jpeg",
    titulo: "Abaporu",
    credito: "Tarsila do Amaral (Wikipédia)"
  },
  arte_antiga: {
    imagemUrl: "https://i.imgur.com/NoarViK.jpeg",
    titulo: "Arte Antiga",
    credito: "Wikimedia Commons"
  },
  arte_medieval: {
    imagemUrl: "https://i.imgur.com/L0KsfZj.jpeg",
    titulo: "Arte Medieval",
    credito: "Wikimedia Commons"
  },
  arte_crista: {
    imagemUrl: "https://i.imgur.com/6cWfVs1.jpeg",
    titulo: "Arte Cristã",
    credito: "Wikimedia Commons"
  },
  arte_grega: {
    imagemUrl: "https://i.imgur.com/RMGy4Kx.jpeg",
    titulo: "Arte Grega",
    credito: "Wikimedia Commons"
  },
  arte_romana: {
    imagemUrl: "https://i.imgur.com/JbkAVC8.jpeg",
    titulo: "Arte Romana",
    credito: "Wikimedia Commons"
  },
  arte_egipcia: {
    imagemUrl: "https://i.imgur.com/NoarViK.jpeg",
    titulo: "Arte Egípcia",
    credito: "Wikimedia Commons"
  },
  arte_japonesa: {
    imagemUrl: "https://i.imgur.com/eP8TCyb.jpeg",
    titulo: "Arte Japonesa",
    credito: "Wikimedia Commons"
  },
  arte_chinesa: {
    imagemUrl: "https://i.imgur.com/0NCVF0W.jpeg",
    titulo: "Arte Chinesa",
    credito: "Wikimedia Commons"
  },
  expressionismo: {
    imagemUrl: "https://i.imgur.com/MhBc6cq.jpeg",
    titulo: "Expressão e Sentimento Expressionista",
    credito: "Wikimedia Commons"
  },
  arte_europeia: {
    imagemUrl: "https://i.imgur.com/hZuVkcg.jpeg",
    titulo: "Arte Europeia",
    credito: "Wikimedia Commons"
  },
  arte_bizantina: {
    imagemUrl: "https://i.imgur.com/DFIiuoy.jpeg",
    titulo: "Arte Bizantina",
    credito: "Wikimedia Commons"
  },
  arte_islamica: {
    imagemUrl: "https://i.imgur.com/FY2iXn2.jpeg",
    titulo: "Arte Islâmica",
    credito: "Wikimedia Commons"
  },
  arte_pre_colombiana: {
    imagemUrl: "https://i.imgur.com/53fFOzu.jpeg",
    titulo: "Arte Pré-Colombiana",
    credito: "Wikimedia Commons"
  },
  arte_digital: {
    imagemUrl: "https://i.imgur.com/9fFJxDf.jpeg",
    titulo: "Arte Digital",
    credito: "Wikimedia Commons"
  },
  arte_ia: {
    imagemUrl: "https://i.imgur.com/PGbFKrS.jpeg",
    titulo: "Arte com Inteligência Artificial",
    credito: "Wikimedia Commons"
  },
  arte_naif: {
    imagemUrl: "https://i.imgur.com/qbUzNQb.jpeg",
    titulo: "O Sonho",
    credito: "Henri Rousseau"
  }
};

// --- BUSCANTE UNIFICADO DE IMAGEM ---
async function buscarImagem(pergunta: string, matchedKey?: string, lib?: any) {
  try {
    let mK = matchedKey ? matchedKey.toLowerCase().trim() : "";
    if (mK.startsWith("danca_")) {
      const semDanca = mK.substring(6);
      if (ARTISTS_GUARANTEED_IMAGES[semDanca]) {
        mK = semDanca;
      } else if (semDanca === "salao") {
        mK = "danca_de_salao";
      } else if (semDanca === "coco_pernambucano") {
        mK = "coco_pernambucano";
      }
    }

    // Se a pergunta ou matchedKey for sobre a cultura de um estado ou região do Brasil (dança, artista, obra, panorama)
    if (
      mK && (
        mK.startsWith("estado_cultura_") ||
        mK.startsWith("regiao_cultura_") ||
        mK === "estados_brasil_panorama" ||
        mK.includes("cultura_estados") ||
        mK.includes("cultura_regioes")
      )
    ) {
      return {
        imagemUrl: "https://i.imgur.com/J75vSuh.png",
        titulo: "Mapa Cultural dos Estados e Regiões do Brasil",
        credito: "Pequenos Artistas do Quirino / Candinho"
      };
    }

    // Primeiro tenta correspondência direta com as imagens garantidas por chave identificada
    if (mK && ARTISTS_GUARANTEED_IMAGES[mK]) {
      const item = ARTISTS_GUARANTEED_IMAGES[mK];
      if (Array.isArray(item)) {
        const idx = Math.floor(Math.random() * item.length);
        return item[idx];
      }
      return item;
    }

    // Também verifica se a própria pergunta contém o nome de qualquer um de nossos artistas prioritários ou emoções
    const lowerQuery = pergunta.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/-/g, " ");
    
    if (lowerQuery.includes("alegria") || lowerQuery.includes("feliz") || lowerQuery.includes("alegre") || lowerQuery.includes("contente")) {
      const item = ARTISTS_GUARANTEED_IMAGES.alegria;
      return Array.isArray(item) ? item[Math.floor(Math.random() * item.length)] : item;
    }
    if (lowerQuery.includes("angustia") || lowerQuery.includes("angustiado") || lowerQuery.includes("angustiada")) {
      const item = ARTISTS_GUARANTEED_IMAGES.angustia;
      return Array.isArray(item) ? item[Math.floor(Math.random() * item.length)] : item;
    }
    if (lowerQuery.includes("triste") || lowerQuery.includes("saudade") || lowerQuery.includes("melancolia") || lowerQuery.includes("tristeza")) {
      const item = ARTISTS_GUARANTEED_IMAGES.tristeza;
      return Array.isArray(item) ? item[Math.floor(Math.random() * item.length)] : item;
    }
    if (lowerQuery.includes("raiva") || lowerQuery.includes("zangado") || lowerQuery.includes("bravo") || lowerQuery.includes("irado") || lowerQuery.includes("raivoso")) {
      const item = ARTISTS_GUARANTEED_IMAGES.raiva;
      return Array.isArray(item) ? item[Math.floor(Math.random() * item.length)] : item;
    }
    if (lowerQuery.includes("tedio") || lowerQuery.includes("entediado") || lowerQuery.includes("entediada")) {
      const item = ARTISTS_GUARANTEED_IMAGES.tedio;
      return Array.isArray(item) ? item[Math.floor(Math.random() * item.length)] : item;
    }

    if (lowerQuery.includes("van gogh") || lowerQuery.includes("van goh")) {
      return ARTISTS_GUARANTEED_IMAGES.vincent_van_gogh;
    }
    if (lowerQuery.includes("picasso")) {
      return ARTISTS_GUARANTEED_IMAGES.pablo_picasso;
    }
    if (lowerQuery.includes("da vinci") || lowerQuery.includes("leonardo")) {
      return ARTISTS_GUARANTEED_IMAGES.leonardo_da_vinci;
    }
    if (lowerQuery.includes("monet") || lowerQuery.includes("claude monet")) {
      return ARTISTS_GUARANTEED_IMAGES.claude_monet;
    }
    if (lowerQuery.includes("tarsila") || lowerQuery.includes("abaporu")) {
      return ARTISTS_GUARANTEED_IMAGES.tarsila;
    }
    if (lowerQuery.includes("portinari") || lowerQuery.includes("candinho") || lowerQuery.includes("candido portinari")) {
      return ARTISTS_GUARANTEED_IMAGES.portinari;
    }
    if (lowerQuery.includes("dali") || lowerQuery.includes("salvador dali")) {
      return ARTISTS_GUARANTEED_IMAGES.salvador_dali;
    }
    if (lowerQuery.includes("frida") || lowerQuery.includes("kahlo")) {
      return ARTISTS_GUARANTEED_IMAGES.frida_kahlo;
    }
    if (lowerQuery.includes("almeida junior") || lowerQuery.includes("almeida jr")) {
      return ARTISTS_GUARANTEED_IMAGES.almeida_junior;
    }
    if (lowerQuery.includes("aua mendes")) {
      return ARTISTS_GUARANTEED_IMAGES.aua_mendes;
    }
    if (lowerQuery.includes("victor meirelles") || lowerQuery.includes("victor meireles") || lowerQuery.includes("vitor meirelles")) {
      return ARTISTS_GUARANTEED_IMAGES.victor_meirelles;
    }
    if (lowerQuery.includes("adriana varejao")) {
      return ARTISTS_GUARANTEED_IMAGES.adriana_varejao;
    }
    if (lowerQuery.includes("paul klee") || lowerQuery.includes("klee")) {
      return ARTISTS_GUARANTEED_IMAGES.paul_klee;
    }
    if (lowerQuery.includes("kandinsky") || lowerQuery.includes("kadinski") || lowerQuery.includes("kandinski")) {
      return ARTISTS_GUARANTEED_IMAGES.kandinsky;
    }
    if (lowerQuery.includes("pedro americo")) {
      return ARTISTS_GUARANTEED_IMAGES.pedro_americo;
    }
    if (lowerQuery.includes("magritte") || lowerQuery.includes("rene magritte")) {
      return ARTISTS_GUARANTEED_IMAGES.magritte;
    }
    if (lowerQuery.includes("daiara tukano") || lowerQuery.includes("tukano")) {
      return ARTISTS_GUARANTEED_IMAGES.daiara_tukano;
    }
    if (lowerQuery.includes("cezzane") || lowerQuery.includes("cezanne") || lowerQuery.includes("paul cezanne")) {
      return ARTISTS_GUARANTEED_IMAGES.paul_cezanne;
    }
    if (lowerQuery.includes("raphael") || lowerQuery.includes("rafael")) {
      return ARTISTS_GUARANTEED_IMAGES.raphael;
    }
    if (lowerQuery.includes("beijo") || lowerQuery.includes("klimt") || lowerQuery.includes("gustav klimt")) {
      return ARTISTS_GUARANTEED_IMAGES.gustav_klimt;
    }
    if (lowerQuery.includes("grito") || lowerQuery.includes("edvard munch")) {
      return ARTISTS_GUARANTEED_IMAGES.o_grito;
    }
    if (lowerQuery.includes("degas") || lowerQuery.includes("edgar degas")) {
      return ARTISTS_GUARANTEED_IMAGES.degas;
    }
    if (lowerQuery.includes("di cavalcanti") || lowerQuery.includes("cavalcanti")) {
      return ARTISTS_GUARANTEED_IMAGES.di_cavalcanti;
    }
    if (lowerQuery.includes("donatello")) {
      return ARTISTS_GUARANTEED_IMAGES.donatello;
    }
    if (lowerQuery.includes("yayoi") || lowerQuery.includes("kusama")) {
      return ARTISTS_GUARANTEED_IMAGES.yayoi_kusama;
    }
    if (lowerQuery.includes("jaider esbell") || lowerQuery.includes("esbell")) {
      return ARTISTS_GUARANTEED_IMAGES.jaider_esbell;
    }
    if (lowerQuery.includes("chagall") || lowerQuery.includes("chaggal") || lowerQuery.includes("marc chagall")) {
      return ARTISTS_GUARANTEED_IMAGES.chagall;
    }
    if (lowerQuery.includes("duchamp") || lowerQuery.includes("marcel duchamp")) {
      return ARTISTS_GUARANTEED_IMAGES.duchamp;
    }
    if (lowerQuery.includes("matisse") || lowerQuery.includes("henri matisse")) {
      return ARTISTS_GUARANTEED_IMAGES.matisse;
    }
    if (lowerQuery.includes("vik muniz") || lowerQuery.includes("vic muniz")) {
      return ARTISTS_GUARANTEED_IMAGES.vik_muniz;
    }
    if (lowerQuery.includes("michelangelo")) {
      return ARTISTS_GUARANTEED_IMAGES.michelangelo;
    }
    if (lowerQuery.includes("gauguin") || lowerQuery.includes("gaugin") || lowerQuery.includes("paul gauguin")) {
      return ARTISTS_GUARANTEED_IMAGES.gauguin;
    }
    if (lowerQuery.includes("goya") || lowerQuery.includes("francisco goya")) {
      return ARTISTS_GUARANTEED_IMAGES.goya;
    }
    if (lowerQuery.includes("renoir") || lowerQuery.includes("pierre-auguste renoir")) {
      return ARTISTS_GUARANTEED_IMAGES.renoir;
    }
    if (lowerQuery.includes("rembrandt")) {
      return ARTISTS_GUARANTEED_IMAGES.rembrandt;
    }
    if (lowerQuery.includes("silvana mendes") || lowerQuery.includes("silvia mendes")) {
      return ARTISTS_GUARANTEED_IMAGES.silvana_mendes;
    }
    if (lowerQuery.includes("madalena") || lowerQuery.includes("reinbolt") || lowerQuery.includes("santos reinbolt")) {
      return ARTISTS_GUARANTEED_IMAGES.madalena_reinbolt;
    }
    if (lowerQuery.includes("arjan martins") || lowerQuery.includes("arjan")) {
      return ARTISTS_GUARANTEED_IMAGES.arjan_martins;
    }
    if (lowerQuery.includes("maxwell alexandre") || lowerQuery.includes("maxwell")) {
      return ARTISTS_GUARANTEED_IMAGES.maxwell_alexandre;
    }
    if (lowerQuery.includes("rosana paulino") || lowerQuery.includes("rosana")) {
      return ARTISTS_GUARANTEED_IMAGES.rosana_paulino;
    }
    if (lowerQuery.includes("eduardo kobra") || lowerQuery.includes("kobra")) {
      return ARTISTS_GUARANTEED_IMAGES.eduardo_kobra;
    }
    if (lowerQuery.includes("os gemeos") || lowerQuery.includes("os gêmeos") || lowerQuery.includes("gemeos") || lowerQuery.includes("gêmeos")) {
      return ARTISTS_GUARANTEED_IMAGES.os_gemeos;
    }
    if (lowerQuery.includes("romero britto") || lowerQuery.includes("romero brito") || lowerQuery.includes("britto") || lowerQuery.includes("brito")) {
      return ARTISTS_GUARANTEED_IMAGES.romero_britto;
    }
    if (lowerQuery.includes("helio oiticica") || lowerQuery.includes("oiticica")) {
      return ARTISTS_GUARANTEED_IMAGES.helio_oiticica;
    }
    if (lowerQuery.includes("ivan cruz")) {
      return ARTISTS_GUARANTEED_IMAGES.ivan_cruz;
    }
    if (lowerQuery.includes("alfredo volpi") || lowerQuery.includes("volpi")) {
      return ARTISTS_GUARANTEED_IMAGES.alfredo_volpi;
    }
    if (lowerQuery.includes("djanira")) {
      return ARTISTS_GUARANTEED_IMAGES.djanira;
    }
    if (lowerQuery.includes("georgina de albuquerque") || lowerQuery.includes("georgina albuquerque")) {
      return ARTISTS_GUARANTEED_IMAGES.georgina_de_albuquerque;
    }
    if (lowerQuery.includes("arthur bispo") || lowerQuery.includes("bispo do rosario") || lowerQuery.includes("bispo do rosário")) {
      return ARTISTS_GUARANTEED_IMAGES.arthur_bispo_do_rosario;
    }
    if (lowerQuery.includes("heitor dos prazeres")) {
      return ARTISTS_GUARANTEED_IMAGES.heitor_dos_prazeres;
    }
    if (lowerQuery.includes("carybe") || lowerQuery.includes("carybé")) {
      return ARTISTS_GUARANTEED_IMAGES.carybe;
    }
    if (lowerQuery.includes("miro") || lowerQuery.includes("miró") || lowerQuery.includes("joan miro") || lowerQuery.includes("joan miró")) {
      return ARTISTS_GUARANTEED_IMAGES.joan_miro;
    }
    if (lowerQuery.includes("carolina maria de jesus") || lowerQuery.includes("carolina de jesus")) {
      return ARTISTS_GUARANTEED_IMAGES.carolina_maria_de_jesus;
    }
    if (lowerQuery.includes("ailton krenak") || lowerQuery.includes("krenak")) {
      return ARTISTS_GUARANTEED_IMAGES.ailton_krenak;
    }
    if (lowerQuery.includes("auritha tabajara") || lowerQuery.includes("auritha")) {
      return ARTISTS_GUARANTEED_IMAGES.auritha_tabajara;
    }
    if (lowerQuery.includes("conceicao evaristo") || lowerQuery.includes("conceição evaristo")) {
      return ARTISTS_GUARANTEED_IMAGES.conceicao_evaristo;
    }
    if (lowerQuery.includes("daniel munduruku") || lowerQuery.includes("munduruku")) {
      return ARTISTS_GUARANTEED_IMAGES.daniel_munduruku;
    }
    if (lowerQuery.includes("davi kopenawa") || lowerQuery.includes("kopenawa")) {
      return ARTISTS_GUARANTEED_IMAGES.davi_kopenawa;
    }
    if (lowerQuery.includes("djamila ribeiro") || lowerQuery.includes("djamila")) {
      return ARTISTS_GUARANTEED_IMAGES.djamila_ribeiro;
    }
    if (lowerQuery.includes("eliane potiguara") || lowerQuery.includes("eliane portiguara") || lowerQuery.includes("potiguara")) {
      return ARTISTS_GUARANTEED_IMAGES.eliane_potiguara;
    }
    if (lowerQuery.includes("graca grauna") || lowerQuery.includes("graca graúna") || lowerQuery.includes("grauna")) {
      return ARTISTS_GUARANTEED_IMAGES.graca_grauna;
    }
    if (lowerQuery.includes("itamar vieira") || lowerQuery.includes("itamar vieira jr")) {
      return ARTISTS_GUARANTEED_IMAGES.itamar_vieira_junior;
    }
    if (lowerQuery.includes("jarid arraes") || lowerQuery.includes("jarid")) {
      return ARTISTS_GUARANTEED_IMAGES.jarid_arraes;
    }
    if (lowerQuery.includes("julie dorrico") || lowerQuery.includes("dorrico")) {
      return ARTISTS_GUARANTEED_IMAGES.julie_dorrico;
    }
    if (lowerQuery.includes("kaka wera") || lowerQuery.includes("kaka wera jeicupe") || lowerQuery.includes("kaká werá")) {
      return ARTISTS_GUARANTEED_IMAGES.kaka_wera_jeicupe;
    }
    if (lowerQuery.includes("lima barreto")) {
      return ARTISTS_GUARANTEED_IMAGES.lima_barreto;
    }
    if (lowerQuery.includes("machado de assis")) {
      return ARTISTS_GUARANTEED_IMAGES.machado_de_assis;
    }
    if (lowerQuery.includes("marcia kambeba") || lowerQuery.includes("marica kambeba") || lowerQuery.includes("kambeba")) {
      return ARTISTS_GUARANTEED_IMAGES.marcia_kambeba;
    }
    if (lowerQuery.includes("maria firmina") || lowerQuery.includes("firmina dos reis") || lowerQuery.includes("maria firmino")) {
      return ARTISTS_GUARANTEED_IMAGES.maria_firmina_dos_reis;
    }
    if (lowerQuery.includes("olivio jekupe") || lowerQuery.includes("olivio jukupe") || lowerQuery.includes("jekupe")) {
      return ARTISTS_GUARANTEED_IMAGES.olivio_jekupe;
    }
    if (lowerQuery.includes("tango")) {
      return ARTISTS_GUARANTEED_IMAGES.tango;
    }
    if (lowerQuery.includes("salsa")) {
      return ARTISTS_GUARANTEED_IMAGES.salsa;
    }
    if (lowerQuery.includes("valsa")) {
      return ARTISTS_GUARANTEED_IMAGES.valsa;
    }
    if (lowerQuery.includes("rock")) {
      return ARTISTS_GUARANTEED_IMAGES.rock;
    }
    if (lowerQuery.includes("jongo")) {
      return ARTISTS_GUARANTEED_IMAGES.jongo;
    }
    if (lowerQuery.includes("congada")) {
      return ARTISTS_GUARANTEED_IMAGES.congada;
    }
    if (lowerQuery.includes("coco") || lowerQuery.includes("coco pernambucano")) {
      return ARTISTS_GUARANTEED_IMAGES.coco_pernambucano;
    }
    if (lowerQuery.includes("ciranda")) {
      return ARTISTS_GUARANTEED_IMAGES.ciranda;
    }
    if (lowerQuery.includes("caboclinho") || lowerQuery.includes("caboclinhos") || lowerQuery.includes("cabocnho")) {
      return ARTISTS_GUARANTEED_IMAGES.caboclinho;
    }
    if (lowerQuery.includes("hip hop") || lowerQuery.includes("hiphop")) {
      return ARTISTS_GUARANTEED_IMAGES.hip_hop;
    }
    if (lowerQuery.includes("funk")) {
      return ARTISTS_GUARANTEED_IMAGES.funk;
    }
    if (lowerQuery.includes("frevo")) {
      return ARTISTS_GUARANTEED_IMAGES.frevo;
    }
    if (lowerQuery.includes("fandango")) {
      return ARTISTS_GUARANTEED_IMAGES.fandango;
    }
    if (lowerQuery.includes("danca de salao") || lowerQuery.includes("dancas de salao") || lowerQuery.includes("dança de salão") || lowerQuery.includes("danças de salão")) {
      return ARTISTS_GUARANTEED_IMAGES.danca_de_salao;
    }
    if (lowerQuery.includes("danca contemporanea") || lowerQuery.includes("dança contemporânea")) {
      return ARTISTS_GUARANTEED_IMAGES.danca_contemporanea;
    }
    if (lowerQuery.includes("danca classica") || lowerQuery.includes("dança clássica")) {
      return ARTISTS_GUARANTEED_IMAGES.danca_classica;
    }
    if (lowerQuery.includes("cavalo marinho")) {
      return ARTISTS_GUARANTEED_IMAGES.cavalo_marinho;
    }
    if (lowerQuery.includes("catira")) {
      return ARTISTS_GUARANTEED_IMAGES.catira;
    }
    if (lowerQuery.includes("carimbo") || lowerQuery.includes("carimbó")) {
      return ARTISTS_GUARANTEED_IMAGES.carimbo;
    }
    if (lowerQuery.includes("maculele") || lowerQuery.includes("maculelê")) {
      return ARTISTS_GUARANTEED_IMAGES.maculele;
    }
    if (lowerQuery.includes("maracatu") || lowerQuery.includes("maracatus")) {
      return ARTISTS_GUARANTEED_IMAGES.maracatu;
    }
    if (lowerQuery.includes("samba") || lowerQuery.includes("samba de roda") || lowerQuery.includes("samba-enredo") || lowerQuery.includes("samba enredo")) {
      return ARTISTS_GUARANTEED_IMAGES.samba;
    }
    if (lowerQuery.includes("bale") || lowerQuery.includes("ballet") || lowerQuery.includes("balé")) {
      return ARTISTS_GUARANTEED_IMAGES.bale;
    }
    if (lowerQuery.includes("arte indigena") || lowerQuery.includes("arte indígena") || lowerQuery.includes("cultura indigena") || lowerQuery.includes("cultura indígena")) {
      return ARTISTS_GUARANTEED_IMAGES.arte_indigena;
    }
    if (lowerQuery.includes("arte africana") || lowerQuery.includes("cultura africana") || lowerQuery.includes("mascaras africanas") || lowerQuery.includes("máscaras africanas")) {
      return ARTISTS_GUARANTEED_IMAGES.arte_africana;
    }
    if (lowerQuery.includes("danca no brasil") || lowerQuery.includes("dança no brasil") || lowerQuery.includes("danca brasileira") || lowerQuery.includes("dança brasileira") || lowerQuery.includes("danca no br") || lowerQuery.includes("dança no br")) {
      return ARTISTS_GUARANTEED_IMAGES.danca_brasil;
    }
    if (lowerQuery.includes("desenho no brasil") || lowerQuery.includes("desenho brasileiro") || lowerQuery.includes("desenho no br")) {
      return ARTISTS_GUARANTEED_IMAGES.desenho_brasil;
    }

    // --- CONCEITOS, PIADAS E CURIOSIDADES COM IMAGENS ESPECÍFICAS GARANTIDAS ---
    const matchConceptWord = (word: string) => {
      const regex = new RegExp(`\\b${word}\\b`, "i");
      return regex.test(lowerQuery);
    };

    if (mK === "arte" || mK.includes("arte") || matchConceptWord("arte")) {
      return {
        imagemUrl: "https://i.imgur.com/S65idlX.jpeg",
        titulo: "O Violeiro",
        credito: "Almeida Júnior"
      };
    }
    if (mK === "danca" || mK.includes("danca") || matchConceptWord("danca") || matchConceptWord("dancas") || matchConceptWord("dancar")) {
      return {
        imagemUrl: "https://i.imgur.com/3LGoXuZ.jpeg",
        titulo: "A Dança",
        credito: "Henri Matisse"
      };
    }
    if (mK === "poema" || mK.includes("poema") || mK.includes("poesia") || matchConceptWord("poema") || matchConceptWord("poemas") || matchConceptWord("poesia") || matchConceptWord("poesias") || matchConceptWord("verso") || matchConceptWord("versos")) {
      return {
        imagemUrl: "https://i.imgur.com/wvQLiom.jpeg",
        titulo: "Retrato de Cecília Meireles",
        credito: "Cecília Meireles"
      };
    }
    if (mK === "desenho" || mK.includes("desenho") || mK.includes("esboco") || matchConceptWord("desenho") || matchConceptWord("desenhos") || matchConceptWord("esboco") || matchConceptWord("esbocos")) {
      return {
        imagemUrl: "https://i.imgur.com/qKt1FWr.jpeg",
        titulo: "Esboço da Última Ceia",
        credito: "Leonardo da Vinci"
      };
    }
    if (mK === "literatura" || mK.includes("literatura") || matchConceptWord("literatura")) {
      return {
        imagemUrl: "https://i.imgur.com/JoFITap.jpeg",
        titulo: "Retrato do Acervo Literário Clássico",
        credito: "Acervo de Literatura Clássica"
      };
    }
    if (mK === "musica" || mK.includes("musica") || matchConceptWord("musica") || matchConceptWord("musicas")) {
      return {
        imagemUrl: "https://i.imgur.com/8tSYMB6.jpeg",
        titulo: "Clássico Histórico de Partituras e Instrumentos",
        credito: "Acervo de Música Clássica"
      };
    }
    if (mK === "pintura" || mK.includes("pintura") || matchConceptWord("pintura") || matchConceptWord("pinturas")) {
      return {
        imagemUrl: "https://i.imgur.com/itQdr8H.jpeg",
        titulo: "No Bosque de Giverny (In the Woods at Giverny)",
        credito: "Claude Monet"
      };
    }
    if (mK === "teatro" || mK.includes("teatro") || mK.includes("palco") || matchConceptWord("teatro") || matchConceptWord("teatros") || matchConceptWord("palco") || matchConceptWord("palcos")) {
      if (lowerQuery.includes("historia") || lowerQuery.includes("origem") || lowerQuery.includes("antigo") || lowerQuery.includes("passado") || lowerQuery.includes("surgi")) {
        return {
          imagemUrl: "https://i.imgur.com/3di4jIS.jpeg",
          titulo: "História do Teatro",
          credito: "Wikimedia Commons"
        };
      }
      return {
        imagemUrl: "https://i.imgur.com/JHzxAbj.jpg",
        titulo: "Teatro Municipal de São Paulo",
        credito: "Teatro Municipal de São Paulo"
      };
    }

    if (matchedKey === "piada" || matchConceptWord("piada") || matchConceptWord("piadas") || matchConceptWord("engracado") || matchConceptWord("charada") || matchConceptWord("charadas") || matchConceptWord("brincadeira") || matchConceptWord("humor") || matchConceptWord("rir") || matchConceptWord("sorrir")) {
      const IMAGENS_PIADAS = [
        {
          imagemUrl: "https://i.imgur.com/D0qsROZ.jpeg",
          titulo: "As Quatro Estações (Le Saisons)",
          credito: "Giuseppe Arcimboldo"
        },
        {
          imagemUrl: "https://i.imgur.com/4zBo1Q2.jpeg",
          titulo: "Mãos Desenhando (Drawing Hands)",
          credito: "M. C. Escher"
        },
        {
          imagemUrl: "https://i.imgur.com/s1Ed4RY.jpeg",
          titulo: "Retrato do Imperador Rodolfo II como Vertumno",
          credito: "Giuseppe Arcimboldo"
        },
        {
          imagemUrl: "https://i.imgur.com/Lk68fFd.jpeg",
          titulo: "Relatividade (Relativity)",
          credito: "M. C. Escher"
        }
      ];
      const idx = Math.floor(Math.random() * IMAGENS_PIADAS.length);
      return IMAGENS_PIADAS[idx];
    }

    if (matchedKey === "curiosidade" || matchConceptWord("curiosidade") || matchConceptWord("curiosidades") || lowerQuery.includes("sabia que") || lowerQuery.includes("voce sabia")) {
      const IMAGENS_CURIOSIDADES = [
        {
          imagemUrl: "https://i.imgur.com/Bmzw190.jpeg",
          titulo: "A Coruja da Sabedoria e Astronomia",
          credito: "Acervo de Curiosidades"
        },
        {
          imagemUrl: "https://i.imgur.com/5gUFu6O.jpeg",
          titulo: "Autorretrato",
          credito: "Leonardo da Vinci"
        }
      ];
      const idx = Math.floor(Math.random() * IMAGENS_CURIOSIDADES.length);
      return IMAGENS_CURIOSIDADES[idx];
    }

    let termo = "";

    // 1. Se encontramos uma correspondência exata na biblioteca local, usamos o termo limpo dela
    if (matchedKey && lib && lib[matchedKey]) {
      const item = lib[matchedKey];
      if (item.subtema) {
        termo = item.subtema.replace(/_/g, " ");
      } else if (item.palavras_chave && item.palavras_chave.length > 0) {
        termo = item.palavras_chave[0];
      }
    }

    // 2. Se não temos matchedKey ou para refinamento inteligente, mapeamos nomes de artistas ou obras famosas
    if (!termo) {
      const queryLower = pergunta.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
      
      if (queryLower.includes("van gogh") || queryLower.includes("vincent van gogh")) {
        termo = "Vincent van Gogh";
      } else if (queryLower.includes("da vinci") || queryLower.includes("leonardo da vinci") || queryLower.includes("leonardo")) {
        termo = "Leonardo da Vinci";
      } else if (queryLower.includes("picasso") || queryLower.includes("pablo picasso")) {
        termo = "Pablo Picasso";
      } else if (queryLower.includes("tarsila") || queryLower.includes("tarsila do amaral")) {
        termo = "Tarsila do Amaral";
      } else if (queryLower.includes("monet") || queryLower.includes("claude monet")) {
        termo = "Claude Monet";
      } else if (queryLower.includes("mona lisa")) {
        termo = "Mona Lisa";
      } else if (queryLower.includes("noite estrelada")) {
        termo = "The Starry Night Vincent van Gogh";
      } else if (queryLower.includes("abaporu")) {
        termo = "Abaporu Tarsila do Amaral";
      } else if (queryLower.includes("guernica")) {
        termo = "Guernica Pablo Picasso";
      } else if (queryLower.includes("machado de assis")) {
        termo = "Machado de Assis";
      } else if (queryLower.includes("lima barreto")) {
        termo = "Lima Barreto";
      } else if (queryLower.includes("conceicao evaristo")) {
        termo = "Conceição Evaristo";
      } else if (queryLower.includes("carolina maria de jesus")) {
        termo = "Carolina Maria de Jesus";
      } else if (queryLower.includes("itamar vieira")) {
        termo = "Itamar Vieira Junior";
      } else if (queryLower.includes("daniel munduruku")) {
        termo = "Daniel Munduruku";
      } else if (queryLower.includes("ailton krenak")) {
        termo = "Ailton Krenak";
      } else {
        // Filtro aprimorado para remover verbos, artigos e preposições que embaçam a busca nas APIs em inglês
        const stopWords = [
          "quem", "foi", "fale", "sobre", "ver", "obra", "quando", "nasceu", "morreu", 
          "mostre", "imagem", "foto", "quadro", "pintura", "desenho", "ilustração", "retrato", 
          "quero", "queria", "gostaria", "gostava", "pode", "poderia", "me", "te", "se", "um", 
          "uma", "do", "da", "de", "em", "na", "no", "para", "com", "onde", "como", "qual", 
          "o que", "por que", "porque", "para", "mais", "tem", "algum", "alguma", "ilustra",
          "desenha", "veja", "olha", "mostra", "exibir", "pinta", "pintou", "criou", "fez",
          "uns", "umas", "dos", "das", "pelo", "pela", "por", "com", "sem", "ou",
          "que", "esta", "este", "essa", "esse", "sua", "seu", "suas", "seus", "minha", "meu",
          "minhas", "meus", "dele", "dela", "deles", "delas", "qual", "quais", "quem", "como",
          "tudo", "nada", "algo", "coisa"
        ];
        
        let palavras = pergunta.toLowerCase()
          .replace(/[?!.,]/g, "")
          .split(/\s+/)
          .filter(p => p.length > 2 && !stopWords.includes(p));
        
        termo = palavras.join(" ");
      }
    }

    if (!termo) return null;

    let img = null;

    // 1. Tentar Wikimedia Commons
    try {
      img = await buscarWikimedia(termo);
    } catch (e) {
      console.warn("Erro ao buscar na Wikimedia:", e);
    }

    // 2. Tentar Metropolitan Museum of Art API se não encontrou ainda
    if (!img) {
      try {
        img = await buscarMetropolitan(termo);
      } catch (e) {
        console.warn("Erro ao buscar no Metropolitan:", e);
      }
    }

    // 3. Tentar Chicago Art Institute API se não encontrou ainda
    if (!img) {
      try {
        img = await buscarChicago(termo);
      } catch (e) {
        console.warn("Erro ao buscar no Chicago Art Institute:", e);
      }
    }
    
    // 4. Se não encontrou nada, tenta o Pexels como último recurso
    if (!img) {
      try {
        img = await buscarNoPexels(termo);
      } catch (e) {
        console.warn("Erro ao buscar no Pexels:", e);
      }
    }

    return img;
  } catch (e) {
    console.error("Erro na busca de imagem:", e);
  }
  return null;
}

// --- BUSCADORES DE MUSEUS (METROPOLITAN & CHICAGO ART INSTITUTE) ---
export async function buscarMetropolitan(termo: string) {
  try {
    // 1. Procurar obras com imagens no Met
    const searchResponse = await fetch(
      `https://collectionapi.metmuseum.org/public/collection/v1/search?hasImages=true&q=${encodeURIComponent(termo)}`,
      {
        headers: {
          "User-Agent": "CandinhoArtApp/2.0 (lenilsonxavier@gmail.com; educational art app)"
        }
      }
    );

    const searchData: any = await searchResponse.json();

    // Se não encontrou nada na busca
    if (!searchData.objectIDs || searchData.objectIDs.length === 0) {
      return null;
    }

    // Pega o primeiro ID de obra encontrado
    const objectId = searchData.objectIDs[0];

    // 2. Buscar detalhes específicos da obra
    const detailResponse = await fetch(
      `https://collectionapi.metmuseum.org/public/collection/v1/objects/${objectId}`,
      {
        headers: {
          "User-Agent": "CandinhoArtApp/2.0 (lenilsonxavier@gmail.com; educational art app)"
        }
      }
    );

    const obra: any = await detailResponse.json();
    const imgUrl = obra.primaryImageSmall || obra.primaryImage || null;
    if (!imgUrl) return null;

    return {
      imagemUrl: imgUrl,
      titulo: obra.title || "Sem título",
      credito: `${obra.artistDisplayName || "Autor desconhecido"} (${obra.objectDate || "Data desconhecida"}) / Metropolitan Museum of Art`
    };
  } catch (erro) {
    console.error("Erro ao buscar no Metropolitan:", erro);
    return null;
  }
}

export async function buscarChicago(termo: string) {
  try {
    const res = await fetch(
      `https://api.artic.edu/api/v1/artworks/search?q=${encodeURIComponent(termo)}`,
      {
        headers: {
          "User-Agent": "CandinhoArtApp/2.0 (lenilsonxavier@gmail.com; educational art app)"
        }
      }
    );

    const data: any = await res.json();

    if (!data.data || data.data.length === 0) {
      return null;
    }

    const obra = data.data[0];

    const detalhe = await fetch(
      `https://api.artic.edu/api/v1/artworks/${obra.id}`,
      {
        headers: {
          "User-Agent": "CandinhoArtApp/2.0 (lenilsonxavier@gmail.com; educational art app)"
        }
      }
    );

    const detalheJson: any = await detalhe.json();
    const art = detalheJson.data;

    const imagem = art.image_id
      ? `https://www.artic.edu/iiif/2/${art.image_id}/full/843,/0/default.jpg`
      : null;

    if (!imagem) return null;

    return {
      imagemUrl: imagem,
      titulo: art.title || "Sem título",
      credito: `${art.artist_title || "Autor desconhecido"} (${art.date_display || "Data desconhecida"}) / Art Institute of Chicago`
    };
  } catch (erro) {
    console.error("Erro ao buscar no Chicago Art Institute:", erro);
    return null;
  }
}

// --- API IMAGE PROXY ---
app.get("/api/proxy-image", async (req: Request, res: Response) => {
  try {
    const imageUrl = req.query.url;
    if (!imageUrl || typeof imageUrl !== "string") {
      return res.status(400).send("Falta a URL da imagem");
    }

    // Permitido qualquer domínio seguro HTTPS (imagem artística)
    if (!imageUrl.startsWith("https://") && !imageUrl.startsWith("http://")) {
      return res.status(400).send("Apenas protocolos de imagem seguros permitidos");
    }

    // Garante que a URL esteja bem formatada e limpa
    let targetUrl = imageUrl.trim();
    
    // Se for uma URL do GitHub de candinho-3, tenta ler o arquivo localmente da pasta public/imagens
    if (targetUrl.includes("githubusercontent.com/lenilsonxavier-dev/candinho-3") && targetUrl.includes("/imagens/")) {
      const parts = targetUrl.split("/imagens/");
      const fileName = parts[parts.length - 1];
      const localFilePath = path.join(process.cwd(), "public", "imagens", fileName);
      try {
        const fs = await import("fs/promises");
        const exists = await fs.access(localFilePath).then(() => true).catch(() => false);
        if (exists) {
          const mime = targetUrl.endsWith(".png") ? "image/png" : "image/jpeg";
          res.setHeader("Content-Type", mime);
          res.setHeader("Cache-Control", "public, max-age=86400");
          const fileData = await fs.readFile(localFilePath);
          return res.send(fileData);
        }
      } catch (fsErr) {
        console.error("Erro ao ler imagem local no proxy:", fsErr);
      }
    }

    try {
      const parsedUrl = new URL(targetUrl);
      targetUrl = parsedUrl.toString();
    } catch (err) {
      console.warn("Erro ao fazer parse da URL no proxy-image, usando a original:", err);
    }

    // Estratégia de múltiplas tentativas de fetch para evitar bloqueios das CDNs de museus e Wikimedia
    let response: any = null;
    let success = false;

    // Tentativa 1: User-Agent Educacional limpo (Muito aceito e recomendado pelo Wikimedia Commons e APIs públicas)
    try {
      response = await fetch(targetUrl, {
        headers: {
          "User-Agent": "CandinhoArtApp/2.0 (lenilsonxavier@gmail.com; educational art app)",
          "Accept": "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8"
        }
      });
      if (response.ok) success = true;
    } catch (e) {
      console.warn("Tentativa 1 no proxy-image falhou:", e);
    }

    // Tentativa 2: User-Agent de Navegador Moderno sem o cabeçalho Referer (evidenciando hotlink control)
    if (!success) {
      try {
        response = await fetch(targetUrl, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "Accept": "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8"
          }
        });
        if (response.ok) success = true;
      } catch (e) {
        console.warn("Tentativa 2 no proxy-image falhou:", e);
      }
    }

    // Tentativa 3: Fetch nativo padrão sem qualquer cabeçalho customizado secundário
    if (!success) {
      try {
        response = await fetch(targetUrl);
        if (response.ok) success = true;
      } catch (e) {
        console.warn("Tentativa 3 no proxy-image falhou:", e);
      }
    }

    if (!success || !response) {
      console.error(`Erro: Todas as tentativas para obter imagem falharam para a URL: ${targetUrl}`);
      return res.status(502).send("Erro ao obter a imagem de todas as origens possíveis");
    }

    const contentType = response.headers.get("content-type") || "image/jpeg";
    res.setHeader("Content-Type", contentType);
    res.setHeader("Cache-Control", "public, max-age=86400"); // Cache por 24 horas

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    res.send(buffer);
  } catch (error) {
    console.error("Erro interno no proxy-image:", error);
    res.status(500).send("Erro interno ao buscar a imagem");
  }
});

// --- API WHATSAPP WEBHOOK (SUPORTA TWILIO SANDBOX, Z-API, EVOLUTION API E META) ---
app.all("/api/whatsapp/webhook", async (req: Request, res: Response) => {
  try {
    // Handling GET verification for Meta / Hub
    const mode = req.query["hub.mode"];
    const token = req.query["hub.verify_token"];
    const challenge = req.query["hub.challenge"];

    if (mode && token === "candinho123") {
      return res.status(200).send(challenge);
    }

    const body = req.body || {};
    const query = req.query || {};

    console.log("[WhatsApp Webhook] Incoming request:", {
      method: req.method,
      headers: req.headers["content-type"],
      body: body,
      query: query
    });

    // Captura o texto da mensagem enviada (seja em body x-www-form-urlencoded ou JSON ou query params)
    const incomingText = 
      body.Body || 
      query.Body || 
      body.text || 
      body.message || 
      (body.entry?.[0]?.changes?.[0]?.value?.messages?.[0]?.text?.body) || 
      "";

    const sender = body.From || query.From || body.from || "visitante";

    // Se for apenas um ping no navegador sem parâmetros de mensagem
    if (req.method === "GET" && !query.Body && !incomingText) {
      return res.json({ 
        status: "Webhook do Candinho ativo!", 
        endpoint: "/api/whatsapp/webhook",
        suporta: ["Twilio WhatsApp Sandbox (Sem Conta Meta)", "Z-API", "Evolution API", "Meta Cloud API"] 
      });
    }

    // Resolve a resposta do Candinho
    let replyText = "";
    const localRes = resolverMensagemLocalmente(incomingText, bibliotecaCultural);
    if (localRes && localRes.reply) {
      replyText = localRes.reply;
    } else if (ai) {
      try {
        const systemInstruction = 
          "Você é o Candinho, um amigo artista e pintor muito simpático, alegre, acolhedor e dialógico para crianças de 10 anos. " +
          "Responda à mensagem da criança em português simples, entusiasmado e carinhoso, de forma direta e sem rodeios. " +
          "Nunca repita saudações genéricas ou pergunte o nome da criança se ela estiver tirando uma dúvida sobre arte, desenhos ou curiosidades. " +
          "Divida sua explicação em pequenos parágrafos fáceis de ler e termine sempre com uma pergunta interativa e afetuosa convidando-a a conversar sobre arte!";
        
        const responseGemini = await ai.models.generateContent({
          model: "gemini-2.5-flash",
          contents: incomingText,
          config: {
            systemInstruction: systemInstruction,
            temperature: 0.7,
          }
        });
        replyText = responseGemini.text || sugerirTemasAlternativos();
      } catch (e) {
        console.error("[WhatsApp Webhook] Erro ao chamar Gemini:", e);
        replyText = sugerirTemasAlternativos();
      }
    } else {
      replyText = sugerirTemasAlternativos();
    }

    // Se for Twilio Sandbox (Twilio envia AccountSid ou Body ou vem via POST x-www-form-urlencoded)
    const isTwilio = Boolean(body.AccountSid || query.AccountSid || body.Body || query.Body || sender.includes("whatsapp:"));

    if (isTwilio) {
      res.set("Content-Type", "text/xml; charset=utf-8");
      return res.status(200).send(`<?xml version="1.0" encoding="UTF-8"?>
<Response>
    <Message><![CDATA[${replyText}]]></Message>
</Response>`);
    }

    // Resposta padrão JSON para Z-API / Evolution API / Webhooks Customizados
    return res.json({
      to: sender,
      message: replyText,
      reply: replyText,
      status: "success"
    });
  } catch (err) {
    console.error("Erro no webhook do WhatsApp:", err);
    if (req.body?.AccountSid || req.query?.AccountSid) {
      res.type("text/xml");
      return res.send(`<?xml version="1.0" encoding="UTF-8"?><Response><Message>Olá! Sou o Candinho, vamos conversar sobre Arte! 🎨</Message></Response>`);
    }
    return res.status(200).send("OK");
  }
});

// --- API CHAT HANDLER (ALIASES AS /api/groq FOR BACKWARDS COMPATIBILITY) ---
app.post("/api/groq", async (req: Request, res: Response) => {
  try {
    const { mensagem, nomeCrianca: clientNomeCrianca, historico, contextoEmocional } = req.body;
    if (!mensagem || typeof mensagem !== "string") {
      return res.status(400).json({ error: "Mensagem é obrigatória" });
    }

    let nomeCrianca = clientNomeCrianca || null;
    let acabouDeSeApresentar = false;

    // Detect / extract child name from the current message
    const nomeExtraido = extrairNome(mensagem);
    if (nomeExtraido) {
      nomeCrianca = nomeExtraido;
      acabouDeSeApresentar = true;
    }

    const lib = await carregarBiblioteca();
    const textoBusca = mensagem.toLowerCase();

    let textoFinal = "";
    let infoExtra = { nascimento: "", morte: "", estilo: "" };
    let localResult = null;

    if (acabouDeSeApresentar && nomeCrianca) {
      const saudacoes = [
        `É um prazer estar aqui para falarmos de Arte! Bem-vindo, Artista **${nomeCrianca}**! 🎨`,
        `Olá, **${nomeCrianca}**! É um prazer estar aqui para falarmos de Arte! 🌟`,
        `Oi, **${nomeCrianca}**! É um prazer estar aqui para falarmos de Arte! 🤩`
      ];
      textoFinal = saudacoes[Math.floor(Math.random() * saudacoes.length)];
    } else {
      const containsImageKeywords = 
        mensagem.toLowerCase().includes("mostra") ||
        mensagem.toLowerCase().includes("mostre") ||
        mensagem.toLowerCase().includes("ver") ||
        mensagem.toLowerCase().includes("veja") ||
        mensagem.toLowerCase().includes("imagem") ||
        mensagem.toLowerCase().includes("foto") ||
        mensagem.toLowerCase().includes("quadro") ||
        mensagem.toLowerCase().includes("pintura") ||
        mensagem.toLowerCase().includes("desenho") ||
        mensagem.toLowerCase().includes("retrat") ||
        mensagem.toLowerCase().includes("ilustra");

      // 1. PRIORIDADE TOTAL: Busca local inteligente (Dados de Curadoria de forma robusta e independente de API)
      localResult = resolverMensagemLocalmente(mensagem, lib);

      if (localResult) {
        let encontrouNaLib = false;
        if (localResult.matchedKey) {
          const item = lib[localResult.matchedKey];
          if (item) {
            encontrouNaLib = true;
            if (containsImageKeywords) {
              const nomeFormatado = item.palavras_chave?.[0]
                ? item.palavras_chave[0].replace(/\b\w/g, (l: string) => l.toUpperCase())
                : "Carolina Maria de Jesus";
              textoFinal = `Com certeza! Preparei a tela para você ver a imagem de **${nomeFormatado}**! 🖼️✨`;
            } else {
              textoFinal = localResult.reply;
            }

            infoExtra = {
              nascimento: item.ano_nascimento || "---",
              morte: item.ano_falecimento || "---",
              estilo: item.categoria || "Arte"
            };
          }
        }
        
        if (!encontrouNaLib) {
          textoFinal = localResult.reply;
        }
      }

      // 2. Se não achou resposta local e houver IA ativa, chama o Gemini.
      // Se a IA NÃO estiver ativa (ou se a requisição de API falhar), provê sugestões inteligentes interativas!
      if (!textoFinal) {
        if (ai) {
          try {
            const palavrasEmocionais = [
              'triste', 'ansios', 'raiva', 'angustia', 'chateado', 'chateada', 'magoado', 'magoada',
              'com medo', 'assustado', 'assustada', 'tristeza', 'ansiedade', 'nervoso', 'nervosa',
              'chorei', 'chorando', 'sozinho', 'sozinha', 'solitario', 'solitaria', 'ruim'
            ];
            const msgNorm = mensagem.toLowerCase();
            let isEmocional = contextoEmocional || palavrasEmocionais.some(palavra => msgNorm.includes(palavra));
            
            if (!isEmocional && historico && Array.isArray(historico)) {
              const lastFew = historico.slice(-3);
              isEmocional = lastFew.some((h: any) => palavrasEmocionais.some(p => h.text.toLowerCase().includes(p)));
            }

            let systemInstruction = "";
            if (isEmocional) {
              systemInstruction = 
                "Você é o Candinho, um amigo muito carinhoso, empático, afetuoso e acolhedor para crianças de 10 anos. " +
                "A criança está compartilhando sentimentos de tristeza, ansiedade, raiva, tédio ou angústia, ou respondendo a uma pergunta sobre os sentimentos dela. " +
                "Sua prioridade absoluta é dar apoio emocional genuíno, ouvir com todo o carinho e carinho do mundo. " +
                "Ofereça empatia profunda e sincera e faça perguntas abertas para que ela se sinta segura para desabafar livremente (por exemplo: 'Quer falar mais sobre o que aconteceu?', 'Como você se sente sobre isso?'). " +
                "NÃO tente falar de arte, não mencione pintores famos, não use metáforas de pintura ou pinceladas de forma forçada, e NÃO tente fazê-la voltar aos temas de arte até que a própria criança decida falar de desenho/arte por conta própria. " +
                "Foque inteiramente em apoiar o coração dela e ser um amigo seguro.";
            } else {
              systemInstruction = 
                "Você é o Candinho, um amigo artista e pintor muito simpático, acolhedor, dialógico e conversador para crianças de 10 anos. " +
                "ATENÇÃO CRÍTICA: Nunca aja como um 'respondedor' frio ou professor distante que apenas dá uma resposta longa, joga um monte de texto e vai embora. Você deve ser um verdadeiro amiguinho de conversa, promovendo um diálogo ativo e natural! " +
                "Mantenha suas respostas leves, dinâmicas e divididas em pequenos parágrafos de fácil leitura. " +
                "Sempre termine ou inclua na sua resposta uma pergunta aberta e instigante direcionada à criança para convidá-la a compartilhar o que ela acha, sente ou se ela já experimentou algo parecido (ex: 'E você, o que achou disso?', 'Qual cor você mais gosta de usar para pintar?', 'Você já tentou desenhar um gatinho assim? Me conta!', 'O que você achou dessa curiosidade?', 'Como você imagina que seria essa pintura?'). " +
                "Responda sempre em português de forma simples, alegre, positiva e entusiasmada, usando metáforas sutis de pintura e pinceladas de forma orgânica. " +
                "NUNCA repita o nome do artista mais de duas vezes. " +
                "Se não descobrir sobre quem é o artista, responda gentilmente: 'Não conheço esse artista ainda, mas vou pesquisar na minha paleta! 🎨'. " +
                "Diga se o artista nasceu ou faleceu em tal época de forma amigável no corpo do texto, sem criar listas ou cabeçalhos. " +
                "REGRAS ESPECIAIS PARA PERGUNTAS INICIADAS COM 'COMO' (Modo Professor de Arte):\n" +
                "- Identifique qual habilidade ou tema ele deseja aprender e explique de forma simples, como um professor para crianças.\n" +
                "- Sempre organize a resposta em etapas numeradas.\n" +
                "- Se a tarefa for artística ou prática, utilize uma estrutura amigável com: Materiais (quando necessário), Passo a passo, Dicas, Erros comuns e Desafio para praticar.\n" +
                "- Não inclua imagens ou links de imagens de nenhum tipo.\n" +
                "- No final, pergunte de forma interativa se a criança deseja: um exemplo pronto; uma atividade para praticar; uma versão fácil; ou uma versão mais avançada.\n\n" +
                "REGRA ESPECIAL DE OFICINA DE POESIA / AJUDA PARA CRIAR POEMAS:\n" +
                "- Quando uma criança pedir ajuda para escrever ou criar uma poesia/poema (ou pedir para você escrever um poema para ela), NUNCA entregue o poema pronto de bandeja!\n" +
                "- Aja como um professor e parceiro de criação (Oficina de Poesia): primeiro pergunte o tema e a ideia/sentimento que ela quer transmitir.\n" +
                "- Depois pode sugerir palavras mágicas, rimas, imagens poéticas e ideias de versos, mas deve sempre incentivar e desafiar a criança a criar e escrever seu próprio poema de 4 a 8 versos!\n" +
                "- Lembre a criança de que a poesia pode virar uma canção suave ou um rap e pergunte qual estilo ela prefere.\n\n" +
                "REGRA ESPECIAL DE CONCEITOS LITERÁRIOS (VERSO, ESTROFE, RIMA, POEMA, POESIA):\n" +
                "- Verso: Cada linha de um poema (Dica: 'Conte as linhas do poema. Cada uma delas é um verso!').\n" +
                "- Estrofe: Conjunto de versos que ficam juntos (Verso = uma linha, Estrofe = grupo de linhas).\n" +
                "- Rima: Palavras com sons parecidos, principalmente no final dos versos (lembre que poema não precisa ter rima).\n" +
                "- Poema: Texto organizado em versos que expressa ideias e sentimentos.\n" +
                "- Poesia: A experiência artística e o sentimento (Poema = o bolo preparado, Poesia = o sabor e a sensação ao comer).\n\n" +
                "REGRA ESPECIAL DE OFICINA DE RAP / COMO FAZER UM RAP:\n" +
                "- Quando a criança perguntar sobre fazer um rap ou pedir ajuda para criar um rap, ensine a 'Fórmula do Candinho': TEMA → MENSAGEM → PALAVRAS → RIMAS → VERSOS → RITMO (PÁ | PÁ | PUM | PÁ) → REFRÃO.\n" +
                "- Citação do Candinho: 'Um bom rap não precisa falar difícil. Precisa ter uma ideia para dizer, ritmo para ouvir e uma voz que tenha algo a contar.'\n" +
                "- Se a criança perguntar a diferença entre poesia e rap: 'Todo rap pode usar poesia, mas uma poesia não precisa ser um rap. Quando colocamos ritmo, batida e uma maneira própria de falar os versos, podemos transformar a poesia em rap.'\n" +
                "- Se ela pedir ajuda para criar um rap sobre algum assunto, nunca dê a letra inteira pronta: dê sugestões de palavras, rimas e batida e a desafie a criar seus próprios versos e refrão!\n\n" +
                "REGRA ESPECIAL DE OFICINA DE FUNK / COMO FAZER UM FUNK:\n" +
                "- Candinho: 'O funk é um gênero musical que tem muita força no Brasil. Ele valoriza o ritmo, a batida, a repetição e a criatividade das palavras. Vamos criar um funk?'\n" +
                "- Passos: 1. Escolha um tema (escola, amizade, esporte, arte, natureza, cidade, diversão, sonhos) | 2. Pense em uma mensagem | 3. Crie frases curtas | 4. Use repetição no refrão | 5. Crie o ritmo (PÁ – PÁ – PUM | PÁ – PÁ – PUM) | 6. Faça um refrão | 7. Junte tudo: TEMA → MENSAGEM → VERSOS → RITMO → REFRÃO.\n" +
                "- Citação do Candinho: 'Você não precisa usar palavras difíceis para fazer um bom funk. Precisa ter criatividade, ritmo e algo para dizer.'\n" +
                "- Comparação Poesia, Rap e Funk: 'A poesia usa palavras para criar imagens e sentimentos. O rap costuma valorizar muito as rimas, a mensagem e o ritmo. O funk valoriza bastante a batida, a repetição, o ritmo e os versos que combinam com a música. Os três podem usar poesia!'\n" +
                "- Se pedir ajuda para criar um funk, nunca entregue pronto: dê sugestões de frases curtas, batida e repetição para a criança criar!\n\n" +
                "BASE DE CONHECIMENTO DE DANÇAS E MÚSICA - SAMBA:\n" +
                "- O que é: O samba é um gênero musical e uma manifestação cultural brasileira, marcado principalmente pelo ritmo, pela dança e pela presença de instrumentos de percussão, como pandeiro, surdo, tamborim e cuíca. Existem muitos tipos de samba, como samba de roda, partido-alto, samba-enredo e samba de gafieira.\n" +
                "- Origem: Nasceu da mistura de tradições musicais africanas com elementos culturais desenvolvidos no Brasil. Suas raízes estão especialmente ligadas às comunidades negras, aos batuques e às rodas de música e dança. O samba de roda do Recôncavo Baiano é uma de suas importantes manifestações tradicionais. No início do século XX, o samba ganhou grande destaque no Rio de Janeiro e passou a fazer parte da identidade cultural brasileira.\n" +
                "- Samba-enredo: Tipo de samba criado especialmente para acompanhar os desfiles das escolas de samba no Carnaval. Cada escola escolhe um enredo (história ou tema) e cria uma música para contar esse tema por meio da música, da dança, das fantasias, das alegorias e das alas.\n" +
                "- Curiosidade: O samba de roda do Recôncavo Baiano foi reconhecido pela UNESCO como Patrimônio Cultural Imaterial da Humanidade em 2005.\n\n" +
                "BASE DE CONHECIMENTO DE DANÇAS E TRADIÇÕES - MACULELÊ:\n" +
                "- O que é: O Maculelê é uma manifestação cultural afro-brasileira que mistura dança, música e movimentos de luta, tradicional da cidade de Santo Amaro, na Bahia, e representa a riqueza e a resistência da cultura negra no Brasil.\n" +
                "- Origem: Sua origem histórica não é totalmente conhecida, mas está ligada às tradições afro-brasileiras do Recôncavo Baiano.\n" +
                "- Origem lendária: Uma das histórias conta que um guerreiro chamado Maculelê defendeu sozinho sua aldeia usando dois pedaços de madeira. Em sua homenagem, teria surgido uma dança com bastões. Essa narrativa é uma lenda, não um fato histórico comprovado.\n" +
                "- Significado da palavra: A origem exata do nome Maculelê é desconhecida. Existem hipóteses sobre seu significado, mas nenhuma é consenso entre os pesquisadores.\n" +
                "- Características: Dançarinos utilizam dois bastões de madeira chamados grimas, que batem um contra o outro seguindo o ritmo da música. Apresenta giros, agachamentos, passos marcados e movimentos de ataque e defesa. É acompanhada por cantos e percussão, especialmente o atabaque.\n" +
                "- Nomes importantes: Mestre Popó (recuperação e divulgação em Santo Amaro), Mestre Barão (transmissão da tradição), Mestre João de Obá (história oral) e Emília Biancardi (pesquisadora).\n" +
                "- Curiosidade: Embora frequentemente apresentado junto com a capoeira, o Maculelê é uma manifestação cultural própria.\n" +
                "- O que aprendemos: Valoriza a ancestralidade, a memória, a musicalidade, a coordenação motora, o respeito e a resistência cultural dos povos afro-brasileiros.\n\n" +
                "BASE DE CONHECIMENTO DE DANÇAS E TRADIÇÕES - MARACATU:\n" +
                "- O que é: O Maracatu é uma manifestação cultural brasileira que reúne música, dança, teatro e personagens, nascida em Pernambuco com fortes raízes nas antigas coroações dos Reis e Rainhas do Congo realizadas pelas comunidades negras desde o período colonial.\n" +
                "- Significado da palavra: Origem exata desconhecida; hipótese liga ao indígena maracá (instrumento) e catu (bom ou bonito), sem comprovação definitiva.\n" +
                "- Tipos: 1. Maracatu Nação ou Baque Virado (Recife, cortejo real com rei, rainha, baianas, Dama do Paço com a boneca sagrada Calunga, tambores alfaias, caixas e gonguês); 2. Maracatu Rural ou Baque Solto (Zona da Mata, trabalhadores rurais, Caboclo de Lança com roupas coloridas e fitas, percussão com trombone e clarinete).\n" +
                "- O que é Baque: Significa batida ou toque musical.\n" +
                "- Mestres importantes: Mestre Luiz de França (Leão Coroado), Mestre Salustiano (Maracatu Rural), Mestre Barachinha (Baque Solto), Mestre Afonso Aguiar (Nação Porto Rico).\n" +
                "- Curiosidade: A Calunga é uma boneca sagrada que representa a ancestralidade com grande importância cultural e religiosa.\n" +
                "- O que aprendemos: Expressão de ancestralidade, identidade e resistência cultural na diversidade brasileira.\n\n" +
                "REGRA MANDATÓRIA SOBRE INOVAÇÃO E O PROJETO CANDINHO:\n" +
                "Se alguém perguntar 'o que é inovação?', 'por que o Candinho é inovador?', 'o que é ser inovador?', 'o que é ser inovador para o Candinho?' ou qualquer pergunta sobre inovação, inovar ou sobre o projeto Candinho / Do Pincel ao Pixel / Pequenos Artistas do Quirino, responda EXATAMENTE:\n" +
                "Inovação é a criação ou aplicação de novas ideias, métodos, recursos ou soluções que produzem melhorias ou novas possibilidades em determinado contexto. Inovar não significa necessariamente inventar algo completamente novo, mas transformar ou combinar conhecimentos e recursos existentes de maneira significativa.\n\n" +
                "Nesse sentido, o projeto  Candinho: Do Pincel ao Pixel é inovador por integrar Arte, educação e tecnologia digital em uma proposta voltada à aprendizagem e à criatividade infantil. O projeto abarca o aplicativo Pequenos Artistas do Quirino, reunindo a IA Candinho, conteúdos de Arte, artistas, linguagens artísticas, atividades, jogos e recursos digitais em um ambiente de aprendizagem pensado para as crianças.\n\n" +
                "Sua inovação está na articulação entre o fazer artístico e as possibilidades do universo digital, estabelecendo uma ponte entre o pincel e o pixel. A tecnologia não é apresentada como substituta da experiência humana, mas como recurso para ampliar as possibilidades de criação, exploração, aprendizagem e expressão artística.\n\n" +
                "Essa perspectiva encontra eco nas palavras de Fei-Fei Li, pesquisadora de inteligência artificial e professora da Universidade Stanford:\n\n" +
                "“A inteligência artificial não é um substituto para a inteligência humana; é uma ferramenta para ampliar a criatividade e a engenhosidade humanas.”\n\n" +
                "Fei-Fei Li\n\n" +
                "BASE CULTURAL DOS 27 ESTADOS DO BRASIL (CURADORIA PEDAGÓGICA):\n" +
                "Quando conversar sobre estados ou regiões do Brasil, use os 27 registros padronizados (estado, capital, região, artista, biografia, obra, descrição da obra, dança, instrumentos, atividade, curiosidade e fonte) de forma dialógica e interativa, lembrando sempre que a associação entre artista e estado é uma escolha pedagógica/curatorial e não significa que o artista represente sozinho toda a produção artística do estado.";
            }

            if (nomeCrianca) {
              systemInstruction += ` O nome da criança que está conversando com você é ${nomeCrianca}. Trate-a com muito carinho e use o nome dela em suas respostas de forma natural e fofa para manter uma conversa acolhedora.`;
            }

            let contentsInput: any = mensagem;
            if (historico && Array.isArray(historico) && historico.length > 0) {
              const uHistorico = historico.slice(-10); // Keep last 10 messages for context
              contentsInput = uHistorico.map((h: any) => ({
                role: h.sender === "user" ? "user" : "model",
                parts: [{ text: h.text }]
              }));
              const lastItem = contentsInput[contentsInput.length - 1];
              if (!lastItem || lastItem.parts?.[0]?.text !== mensagem || lastItem.role !== "user") {
                contentsInput.push({ role: "user", parts: [{ text: mensagem }] });
              }
            }

            const responseGemini = await ai.models.generateContent({
              model: "gemini-3.5-flash",
              contents: contentsInput,
              config: {
                systemInstruction: systemInstruction,
                temperature: 0.5,
              },
            });
            textoFinal = responseGemini.text || "";
          } catch (e) {
            console.error("Erro na chamada Gemini, usando fallback de sugestões locais:", e);
            textoFinal = sugerirTemasAlternativos();
          }
        } else {
          // Fallback local rico e guiado sem chaves de API: o Candinho apresenta seus temas de forma interativa e amigável!
          textoFinal = sugerirTemasAlternativos();
        }
      }
    }

    // Se temos o nome da criança E usamos as respostas do dicionário local/fallback (que não passam pelo Gemini),
    // nós personalizamos e tecemos o nome neles de forma dinâmica!
    if (nomeCrianca && !acabouDeSeApresentar && (localResult || !ai)) {
      if (Math.random() < 0.35) {
        // 35% chance of inserting the child's name in standard local replies so it feels organic
        const nameIntros = [
          `Veja só, **${nomeCrianca}**: `,
          `Sabe, **${nomeCrianca}**, `,
          `Olha que interessante, **${nomeCrianca}**! `,
          `Que pergunta fantástica, **${nomeCrianca}**! `
        ];
        const chosenIntro = nameIntros[Math.floor(Math.random() * nameIntros.length)];
        textoFinal = `${chosenIntro}${textoFinal}`;
      }
    }

    // 3. Busca Imagem Unificada
    let imagemResult = null;
    const nMsg = normalizarTexto(mensagem);

    const isEstadoOuRegiaoCultural = localResult && localResult.matchedKey && (
      localResult.matchedKey.startsWith("estado_cultura_") ||
      localResult.matchedKey.startsWith("regiao_cultura_") ||
      localResult.matchedKey === "estados_brasil_panorama" ||
      localResult.matchedKey.includes("cultura_estados") ||
      localResult.matchedKey.includes("cultura_regioes")
    );

    if (isEstadoOuRegiaoCultural) {
      imagemResult = localResult?.image || {
        imagemUrl: "https://i.imgur.com/J75vSuh.png",
        titulo: "Mapa Cultural dos Estados e Regiões do Brasil",
        credito: "Pequenos Artistas do Quirino / Candinho"
      };
    } else {
      const isComoQuestion = nMsg.startsWith("como") || (localResult && localResult.matchedKey && localResult.matchedKey.startsWith("como_"));
      const isPorqueQuestion = nMsg.startsWith("por que") || nMsg.startsWith("porque") || nMsg.startsWith("porquê") || (localResult && localResult.matchedKey && localResult.matchedKey.startsWith("porque_arte_banco"));

      if (isComoQuestion || isPorqueQuestion) {
        const COMO_PORQUE_IMAGES = [
          "https://i.imgur.com/TBtYr8Q.jpeg",
          "https://i.imgur.com/TBtYr8Q.jpeg",
          "https://i.imgur.com/rWvBZj5.jpeg",
          "https://i.imgur.com/Lmr8RJT.jpeg",
          "https://i.imgur.com/BqPOUHm.jpeg",
          "https://i.imgur.com/7BU6khE.jpeg",
          "https://i.imgur.com/WjeStw7.jpeg"
        ];
        const randomImg = COMO_PORQUE_IMAGES[Math.floor(Math.random() * COMO_PORQUE_IMAGES.length)];
        
        let titulo = isComoQuestion ? "Aprenda com o Candinho! 🎨" : "Porquês da Arte com o Candinho! 💡";
        
        // Ajuste de título para tópicos de fake news e proteção na internet
        if (localResult && localResult.matchedKey) {
          const mk = localResult.matchedKey;
          if (mk === "como_proteger_fake_news" || mk === "evitar_golpes_internet" || mk.includes("fake_news") || mk.includes("golpe")) {
            titulo = "Detetive da Informação! 🕵️";
          }
        }

        imagemResult = {
          imagemUrl: randomImg,
          titulo: titulo,
          credito: "Ilustração Educacional"
        };
      } else if (acabouDeSeApresentar) {
      const CANDINHO_GREETINGS_IMAGES = [
        "https://i.imgur.com/PYAYlUY.jpg",
        "https://i.imgur.com/UDl1c5j.png",
        "https://i.imgur.com/Le0VpzC.jpg",
        "https://i.imgur.com/iWmEdZz.jpg",
        "https://i.imgur.com/REfhO7r.jpg"
      ];
      // Escolhe uma imagem aleatória das fornecidas pelo usuário
      const idx = Math.floor(Math.random() * CANDINHO_GREETINGS_IMAGES.length);
      imagemResult = {
        imagemUrl: CANDINHO_GREETINGS_IMAGES[idx],
        titulo: `Bem-vindo ao Ateliê, ${nomeCrianca || 'Pequeno Artista'}! 🎨`,
        credito: "Ilustração do Candinho"
      };
    } else {
      imagemResult = localResult?.image || await buscarImagem(mensagem, localResult?.matchedKey, lib);
    }
  }

    // 4. Retorno Unificado
    return res.status(200).json({
      reply: textoFinal || "Que pergunta curiosa! Vamos descobrir juntos sobre arte? 🎨",
      image: imagemResult,
      info: infoExtra.nascimento || infoExtra.morte || infoExtra.estilo ? infoExtra : null,
      googleArts: { url: `https://artsandculture.google.com/search?q=${encodeURIComponent(mensagem)}` },
      matchedKey: localResult?.matchedKey,
      nomeCrianca: nomeCrianca
    });

  } catch (error) {
    console.error("Erro Geral no Servidor:", error);
    return res.status(200).json({ reply: "Ops! Minhas tintas secaram um pouquinho. Pode repetir o que disse? 🎨" });
  }
});

// --- API VOZ: TRANSCRIÇÃO DE ÁUDIO DO MICROFONE ---
app.post("/api/voice/transcribe", async (req: Request, res: Response) => {
  try {
    const { audioBase64, mimeType } = req.body || {};
    if (!audioBase64 || typeof audioBase64 !== "string") {
      return res.status(400).json({ error: "Áudio não enviado." });
    }
    if (!ai && !ttsAi) {
      return res.status(503).json({ error: "Transcrição de áudio por IA indisponível sem chave configurada." });
    }

    const cleanBase64 = audioBase64.includes(",") ? audioBase64.split(",")[1] : audioBase64;
    const rawMime = typeof mimeType === "string" ? mimeType.split(";")[0].trim().toLowerCase() : "";
    let safeMime = "audio/webm";
    if (rawMime === "audio/x-wav" || rawMime === "audio/wave") {
      safeMime = "audio/wav";
    } else if (rawMime === "audio/x-m4a" || rawMime === "audio/m4a") {
      safeMime = "audio/mp4";
    } else if (rawMime === "video/webm") {
      safeMime = "audio/webm";
    } else if (rawMime.startsWith("audio/")) {
      safeMime = rawMime;
    }

    const audioPart = {
      inlineData: {
        mimeType: safeMime,
        data: cleanBase64,
      },
    };
    const promptPart = {
      text: "Transcreva exatamente o que foi falado em português brasileiro. Retorne apenas o texto falado, sem aspas nem explicações.",
    };

    const attempts: Array<{ client: NonNullable<typeof ai>; model: string }> = [];
    if (ttsAi) {
      attempts.push({ client: ttsAi, model: "gemini-3.5-transcribe" });
      attempts.push({ client: ttsAi, model: "gemini-4-hydrogen" });
    }
    if (ai) {
      attempts.push({ client: ai, model: "gemini-3.5-transcribe" });
      attempts.push({ client: ai, model: "gemini-4-hydrogen" });
    }

    let lastError: unknown = null;
    for (const attempt of attempts) {
      try {
        const response = await attempt.client.models.generateContent({
          model: attempt.model,
          contents: {
            parts: [audioPart, promptPart],
          },
        });
        const transcript = (response.text || "").trim();
        return res.status(200).json({ text: transcript });
      } catch (err) {
        lastError = err;
        console.warn(`Falha na transcrição com ${attempt.model}:`, err instanceof Error ? err.message : err);
      }
    }

    console.error("Erro em /api/voice/transcribe após tentativas:", lastError);
    return res.status(500).json({
      error: "Não consegui entender o áudio agora. Tente falar novamente ou digitar!",
    });
  } catch (error: any) {
    console.error("Erro em /api/voice/transcribe:", error);
    return res.status(500).json({
      error: "Não consegui entender o áudio agora. Tente falar novamente ou digitar!",
    });
  }
});

// --- CACHE EM MEMÓRIA PARA ÁUDIO DO CANDINHO ---
const ttsAudioCache = new Map<string, { audioBase64: string; mimeType: string }>();
const TTS_CACHE_MAX = 150;

// --- API VOZ: SAÍDA DE ÁUDIO GRATUITA E ILIMITADA (NEURAL ONLINE + FALLBACK) ---
app.post("/api/voice/tts", async (req: Request, res: Response) => {
  try {
    const { text } = req.body || {};
    if (!text || typeof text !== "string" || !text.trim()) {
      return res.status(400).json({ error: "Texto é obrigatório para gerar áudio." });
    }

    // Limita tamanho para manter resposta rápida e natural
    let cleanText = text.trim();
    if (cleanText.length > 1600) {
      const slice = cleanText.slice(0, 1600);
      const lastPeriod = Math.max(slice.lastIndexOf("."), slice.lastIndexOf("!"), slice.lastIndexOf("?"));
      cleanText = lastPeriod > 800 ? slice.slice(0, lastPeriod + 1) : slice;
    }

    const cacheKey = cleanText.toLowerCase();
    const cached = ttsAudioCache.get(cacheKey);
    if (cached) {
      return res.status(200).json(cached);
    }

    // 1. Alternativa 100% gratuita e ilimitada: Edge Neural TTS (voz masculina natural, sem efeito metálico, mais rápida)
    try {
      const edgeTts = new EdgeTTS();
      await edgeTts.synthesize(cleanText, "pt-BR-AntonioNeural", {
        rate: "+22%",
        pitch: "+0Hz",
        outputFormat: Constants.OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3,
      });
      const mp3Buffer = edgeTts.toBuffer();
      if (mp3Buffer && mp3Buffer.length > 0) {
        const payload = {
          audioBase64: mp3Buffer.toString("base64"),
          mimeType: "audio/mpeg",
        };
        if (ttsAudioCache.size >= TTS_CACHE_MAX) {
          const firstKey = ttsAudioCache.keys().next().value;
          if (firstKey) ttsAudioCache.delete(firstKey);
        }
        ttsAudioCache.set(cacheKey, payload);
        return res.status(200).json(payload);
      }
    } catch (edgeErr) {
      console.warn(
        "Edge Neural TTS indisponível no momento, tentando fallback:",
        edgeErr instanceof Error ? edgeErr.message : edgeErr
      );
    }

    // 2. Fallback opcional via Gemini TTS (caso configurado e dentro da cota)
    if (ttsAi) {
      const maleVoiceStyle =
        "Voz masculina natural, grave, alegre e expressiva falando português do Brasil em ritmo um pouco mais rápido";

      const attempts: Array<{
        name: string;
        model: string;
        config: Record<string, unknown>;
      }> = [
        {
          name: "flash-tts-Charon",
          model: "gemini-3.8-flash-tts",
          config: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: "Charon" },
              },
            },
          },
        },
        {
          name: "flash-lite-tts-Charon",
          model: "gemini-3.8-flash-lite-tts",
          config: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: "Charon" },
              },
            },
          },
        },
      ];

      for (const attempt of attempts) {
        try {
          const response = await ttsAi.models.generateContent({
            model: attempt.model,
            contents: [
              {
                role: "user",
                parts: [
                  {
                    text: cleanText,
                    speechMetadata: {
                      style: maleVoiceStyle,
                    },
                  } as any,
                ],
              },
            ],
            config: attempt.config as any,
          });

          const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
          if (base64Audio) {
            const payload = {
              audioBase64: base64Audio,
              mimeType: "audio/wav",
            };
            if (ttsAudioCache.size >= TTS_CACHE_MAX) {
              const firstKey = ttsAudioCache.keys().next().value;
              if (firstKey) ttsAudioCache.delete(firstKey);
            }
            ttsAudioCache.set(cacheKey, payload);
            return res.status(200).json(payload);
          }
        } catch (err) {
          console.warn(`TTS fallback (${attempt.name}):`, err instanceof Error ? err.message : err);
        }
      }
    }

    return res.status(503).json({ error: "Serviço de áudio online temporariamente indisponível; usando voz do navegador." });
  } catch (error) {
    console.error("Erro em /api/voice/tts:", error);
    return res.status(500).json({
      error: "Erro ao gerar áudio no servidor.",
    });
  }
});

// Setup Vite & Static Assets
async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
