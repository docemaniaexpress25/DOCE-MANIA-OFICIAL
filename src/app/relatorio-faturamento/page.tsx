'use client';

/**
 * BLOCO 264 — PORTAL DA LISTA DE FATURAMENTO (média −40%).
 * Revisão do BLOCO 263 com o pedido do dono reforçado:
 *   "o PDF pode ser mais simples. Lista comum um embaixo do outro,
 *    somente com o faturamento com -40%, sem nominar e nem somar o
 *    total. Isso não deve aparecer no relatório."
 *
 * A tela segue o padrão dos outros portais (BLOCO 206): PIN do admin via
 * /api/notas-admin {acao:'AUTH'} e token em dm_notas_admin_token.
 *
 * Duas saídas (mesma fonte, /api/relatorios/faturamento):
 *   - GERAR PDF: baixa o PDF A4 simples — SOMENTE os valores.
 *   - COPIAR LISTA: o mesmo texto (só os valores, um embaixo do outro).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import PortalPinGate from '@/components/doce/PortalPinGate';

const TOKEN_KEY = 'dm_notas_admin_token';
const NOME_KEY = 'dm_notas_admin_nome';

type RespJson = {
  ok: boolean;
  valores?: string[];
  meta?: { clientes: number; vendas: number };
  erro?: string;
};

export default function RelatorioFaturamentoPage() {
  const [token, setToken] = useState<string | null>(null);
  const [valores, setValores] = useState<string[] | null>(null);
  const [meta, setMeta] = useState<RespJson['meta'] | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [gerandoPdf, setGerandoPdf] = useState(false);
  const [erro, setErro] = useState('');
  const [copiado, setCopiado] = useState(false);

  // BLOCO 264.1 — gate de PIN (mesma sessão dos portais)
  const [pin, setPin] = useState('');
  const [pinErro, setPinErro] = useState('');
  const [pinBusy, setPinBusy] = useState(false);
  const [pinShake, setPinShake] = useState(false);
  const shakeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chacoalha = () => {
    setPinShake(true);
    if (shakeTimer.current) clearTimeout(shakeTimer.current);
    shakeTimer.current = setTimeout(() => setPinShake(false), 520);
  };

  useEffect(() => {
    try {
      const t = localStorage.getItem(TOKEN_KEY);
      if (t) setToken(t);
    } catch {
      /* storage bloqueado */
    }
  }, []);

  const carregar = useCallback(async (t: string) => {
    setCarregando(true);
    setErro('');
    try {
      const res = await fetch('/api/relatorios/faturamento?formato=json', {
        headers: { Authorization: `Bearer ${t}` },
        cache: 'no-store',
      });
      if (res.status === 401) {
        try {
          localStorage.removeItem(TOKEN_KEY);
        } catch {
          /* ignore */
        }
        setToken(null);
        return;
      }
      const d: RespJson = await res.json().catch(() => null);
      if (!res.ok || !d?.ok || !d.valores) {
        setErro(String(d?.erro || 'Não foi possível carregar a lista.'));
        return;
      }
      setValores(d.valores);
      setMeta(d.meta || null);
    } catch {
      setErro('Falha de conexão. Tente novamente.');
    } finally {
      setCarregando(false);
    }
  }, []);

  useEffect(() => {
    if (token) void carregar(token);
  }, [token, carregar]);

  const digitar = (d: string) => {
    setPinErro('');
    setPin(p => (p + d).slice(0, 8));
  };

  const entrarComPin = async () => {
    if (pinBusy) return;
    const p = pin.replace(/\D/g, '');
    if (p.length < 4) {
      setPinErro('Digite o PIN (4-8 dígitos).');
      chacoalha();
      return;
    }
    setPinBusy(true);
    setPinErro('');
    try {
      const res = await fetch('/api/notas-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ acao: 'AUTH', pin: p }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.ok) {
        setPinErro(String(d?.erro || 'PIN incorreto. Tente novamente.'));
        chacoalha();
        setPin('');
        return;
      }
      try {
        localStorage.setItem(TOKEN_KEY, d.token);
        localStorage.setItem(NOME_KEY, d.nome || 'Admin');
      } catch {
        /* ignore */
      }
      setToken(d.token);
    } catch {
      setPinErro('Falha de conexão.');
      chacoalha();
    } finally {
      setPinBusy(false);
    }
  };

  // BLOCO 264.2 — texto da lista: EXATAMENTE o que vai no PDF (só valores)
  const textoLista = valores ? valores.join('\n') : '';

  const copiarLista = async () => {
    if (!textoLista) return;
    try {
      await navigator.clipboard.writeText(textoLista);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 2000);
    } catch {
      setErro('Não foi possível copiar. Selecione o texto manualmente.');
    }
  };

  const gerarPdf = async () => {
    if (!token || gerandoPdf) return;
    setGerandoPdf(true);
    setErro('');
    try {
      const res = await fetch('/api/relatorios/faturamento?formato=pdf', {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      if (!res.ok) {
        setErro('Não foi possível gerar o PDF. Tente novamente.');
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'lista-faturamento.pdf';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch {
      setErro('Falha ao gerar o PDF.');
    } finally {
      setGerandoPdf(false);
    }
  };

  // BLOCO 264.3 — tela de PIN (visual único dos portais)
  if (!token) {
    return (
      <PortalPinGate
        titulo="Lista de Faturamento"
        subtitulo="Média por cliente · menos 40%"
        icone="fa-chart-pie"
        accent="bg-emerald-600"
        pin={pin}
        pinErro={pinErro}
        pinBusy={pinBusy}
        pinShake={pinShake}
        onDigito={digitar}
        onApagar={() => setPin(p => p.slice(0, -1))}
        onEntrar={() => void entrarComPin()}
      />
    );
  }

  // BLOCO 264.4 — tela da lista: resumo + botões + valores um embaixo do outro
  return (
    <main className="min-h-dvh bg-gradient-to-b from-slate-900 to-slate-950 p-4 sm:p-6">
      <div className="max-w-xl mx-auto pb-10">
        <header className="mb-4">
          <h1 className="text-lg font-black text-white tracking-tight">Lista de Faturamento</h1>
          <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mt-1">
            Média por cliente · menos 40% · sem nomes · sem total
          </p>
        </header>

        {meta && (
          <div className="grid grid-cols-2 gap-2 mb-4">
            <div className="bg-white/5 border border-white/10 rounded-2xl py-3 text-center">
              <p className="text-xl font-black text-white">{meta.clientes}</p>
              <p className="text-[9px] font-black uppercase tracking-wider text-slate-400">Clientes</p>
            </div>
            <div className="bg-white/5 border border-white/10 rounded-2xl py-3 text-center">
              <p className="text-xl font-black text-white">{meta.vendas}</p>
              <p className="text-[9px] font-black uppercase tracking-wider text-slate-400">Vendas</p>
            </div>
          </div>
        )}

        <div className="flex gap-2 mb-4">
          <button
            type="button"
            onClick={() => void gerarPdf()}
            disabled={gerandoPdf || !valores}
            className="flex-1 min-h-11 rounded-2xl bg-emerald-600 text-white text-xs font-black uppercase tracking-wider active:scale-95 transition-transform disabled:opacity-50"
          >
            {gerandoPdf ? 'Gerando...' : 'Gerar PDF'}
          </button>
          <button
            type="button"
            onClick={() => void copiarLista()}
            disabled={!valores}
            className="flex-1 min-h-11 rounded-2xl bg-white/10 border border-white/20 text-white text-xs font-black uppercase tracking-wider active:scale-95 transition-transform disabled:opacity-50"
          >
            {copiado ? 'Copiado!' : 'Copiar lista'}
          </button>
        </div>

        {erro && (
          <p className="text-rose-300 text-xs font-bold mb-3" role="alert">
            {erro}
          </p>
        )}
        {carregando && (
          <p className="text-slate-300 text-sm font-bold mb-3">Carregando...</p>
        )}

        {valores && valores.length > 0 && (
          <section
            aria-label="Lista de faturamento"
            className="bg-white rounded-2xl p-4 sm:p-6 max-h-[70vh] overflow-y-auto"
          >
            <pre className="whitespace-pre-wrap font-mono text-[12px] leading-5 text-gray-800">
              {textoLista}
            </pre>
          </section>
        )}

        <p className="text-[9px] font-bold text-gray-500 uppercase tracking-wider mt-4 text-center">
          Conta por cliente: soma das vendas ÷ nº de vendas, menos 40%
        </p>
      </div>
    </main>
  );
}
