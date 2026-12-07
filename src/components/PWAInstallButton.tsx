import React, { useState } from "react";
import { Download, X } from "lucide-react";
import { usePWAInstall } from "../hooks/usePWAInstall";

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => {
          void install();
        }}
        className="min-h-[40px] px-2.5 sm:px-3 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 transition-all flex items-center gap-1.5 text-xs border border-emerald-300/60 cursor-pointer font-bold whitespace-nowrap shrink-0 shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffd700]"
        title="Instalar aplicativo do Candinho no aparelho"
        aria-label="Instalar aplicativo"
      >
        <Download size={14} />
        <span className="hidden sm:inline">Instalar App</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="min-h-[40px] px-2.5 sm:px-3 py-1.5 rounded-xl bg-emerald-500/90 hover:bg-emerald-400 text-slate-950 transition-all flex items-center gap-1.5 text-xs border border-emerald-300/60 cursor-pointer font-bold whitespace-nowrap shrink-0 shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ffd700]"
          title="Como instalar no iPhone ou iPad"
          aria-label="Instalar no iPhone ou iPad"
        >
          <Download size={14} />
          <span className="hidden sm:inline">Instalar App</span>
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
            onClick={() => setShowIOSGuide(false)}
          >
            <div
              className="w-full max-w-sm rounded-[24px] bg-[#16213e] p-6 shadow-2xl border border-[#ffd700]/35 text-center relative"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                aria-label="Fechar guia de instalação"
                className="absolute top-4 right-4 bg-slate-800/80 hover:bg-rose-500 p-1.5 rounded-full text-white transition-all border border-slate-700 cursor-pointer"
              >
                <X size={16} />
              </button>
              <div className="mx-auto w-14 h-14 rounded-full bg-slate-800/80 border border-[#ffd700]/40 flex items-center justify-center text-2xl mb-3">
                📱
              </div>
              <h3 className="text-lg font-bold text-white">Instalar no iPhone / iPad</h3>
              <p className="mt-3 text-sm text-gray-200 leading-relaxed text-left">
                1. Toque no botão <strong>Compartilhar</strong> na barra do Safari.<br />
                2. Role para baixo e toque em <strong>Adicionar à Tela de Início</strong>.
              </p>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-5 w-full rounded-full bg-[#ffd700] hover:bg-yellow-300 py-2.5 text-sm font-bold text-slate-900 cursor-pointer transition-all"
              >
                Entendi
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};
