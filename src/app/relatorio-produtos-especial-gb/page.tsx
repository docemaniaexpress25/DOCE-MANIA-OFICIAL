'use client';

/**
 * BLOCO 266 — PORTAL DA LISTA WANFLO COM CÓDIGO ESPECIAL GB (WORD EDITÁVEL).
 *
 * Pedido do dono: "ME TRAGA UMA LISTA DAS WANFLO QUE TIVER CODIGO PRODUTO
 * ESPECIAL GB! ME TRAGA A LISTA EDITAVEL".
 *
 * A tela segue o padrão dos outros portais (BLOCO 206): PIN do admin via
 * /api/notas-admin {acao:'AUTH'} e token em dm_notas_admin_token.
 *
 * Duas saídas (mesma fonte, /api/relatorios/produtos-especial-gb):
 *   - GERAR WORD: baixa o .docx editável — lista simples, um produto por
 *     linha (Produto | Código | Código Especial GB | Preço).
 *   - COPIAR LISTA: as mesmas linhas em texto (TAB separa as colunas) —
 *     cola direto no Excel/Word.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import PortalPinGate from '@/components/doce/PortalPinGate';

const TOKEN_KEY = 'dm_notas_admin_token';
const NOME_KEY = 'dm_notas_admin_nome';

type Linha = { nome: string; codigo: string; codigoGb: string; preco: string; ativo: boolean };
type RespJson = {
  ok: boolean;
  linhas?: Linha[];
  meta?: { total: number; ativos: number };
  erro?: string;
};

export default function RelatorioProdutosEspecialGbPage() {
  const [token, setToken] = useState<string | null>(null);
  const [linhas, setLinhas] = useState<Linha[] | null>(null);
  const [meta, setMeta] = useState<RespJson['meta'] | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [gerandoWord, setGerandoWord] = useState(false);
  const [erro, setErro] = useState('');
  const [copiado, setCopiado] = useState(false);

  // BLOCO 266.1 — gate de PIN (mesma sessão dos portais)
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
      const res = await fetch('/api/relatorios/produtos-especial-gb?formato=json', {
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
      if (!res.ok || !d?.ok || !d.linhas) {
        setErro(String(d?.erro || 'Não foi possível carregar a lista.'));
        return;
      }
      setLinhas(d.linhas);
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

  // BLOCO 266.2 — texto da lista: mesmas linhas do Word (TAB separa colunas
  // ao colar no Excel; no Word colar normal, uma linha abaixo da outra)
  const textoLista = linhas
    ? linhas.map(l => `${l.nome}\t${l.codigo}\t${l.codigoGb}\t${l.preco}`).join('\n')
    : '';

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

  const gerarWord = async () => {
    if (!token || gerandoWord) return;
    setGerandoWord(true);
    setErro('');
    try {
      const res = await fetch('/api/relatorios/produtos-especial-gb?formato=docx', {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      if (!res.ok) {
        setErro('Não foi possível gerar o Word. Tente novamente.');
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'lista-wanflo-especial-gb.docx';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch {
      setErro('Falha ao gerar o Word.');
    } finally {
      setGerandoWord(false);
    }
  };

  // BLOCO 266.3 — tela de PIN (visual único dos portais)
  if (!token) {
    return (
      <PortalPinGate
        titulo="Produtos Wanflo GB"
        subtitulo="Wanflo com código especial GB"
        icone="fa-box"
        accent="bg-amber-600"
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

  // BLOCO 266.4 — tela da lista: resumo + botões + tabela produto/código/GB/preço
  return (
    <main className="min-h-dvh bg-gradient-to-b from-slate-900 to-slate-950 p-4 sm:p-6">
      <div className="max-w-3xl mx-auto pb-10">
        <header className="mb-4">
          <h1 className="text-lg font-black text-white tracking-tight">Produtos Wanflo — Código Especial GB</h1>
          <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mt-1">
            Somente Wanflo que têm código especial GB no cadastro
          </p>
        </header>

        {meta && (
          <div className="grid grid-cols-2 gap-2 mb-4">
            <div className="bg-white/5 border border-white/10 rounded-2xl py-3 text-center">
              <p className="text-xl font-black text-white">{meta.total}</p>
              <p className="text-[9px] font-black uppercase tracking-wider text-slate-400">Produtos</p>
            </div>
            <div className="bg-white/5 border border-white/10 rounded-2xl py-3 text-center">
              <p className="text-xl font-black text-white">{meta.ativos}</p>
              <p className="text-[9px] font-black uppercase tracking-wider text-slate-400">Ativos</p>
            </div>
          </div>
        )}

        <div className="flex gap-2 mb-4">
          <button
            type="button"
            onClick={() => void gerarWord()}
            disabled={gerandoWord || !linhas}
            className="flex-1 min-h-11 rounded-2xl bg-amber-600 text-white text-xs font-black uppercase tracking-wider active:scale-95 transition-transform disabled:opacity-50"
          >
            {gerandoWord ? 'Gerando...' : 'Gerar Word'}
          </button>
          <button
            type="button"
            onClick={() => void copiarLista()}
            disabled={!linhas}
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

        {linhas && linhas.length === 0 && (
          <p className="text-slate-300 text-sm font-bold mb-3">
            Nenhum produto Wanflo com código especial GB no cadastro.
          </p>
        )}

        {linhas && linhas.length > 0 && (
          <section
            aria-label="Lista de produtos Wanflo com código especial GB"
            className="bg-white rounded-2xl max-h-[70vh] overflow-y-auto"
          >
            <div className="overflow-x-auto">
              <table className="w-full text-[12px]">
                <thead className="sticky top-0 bg-gray-100">
                  <tr className="text-left text-[10px] uppercase tracking-wider text-gray-500">
                    <th className="py-2.5 px-3">Produto</th>
                    <th className="py-2.5 px-3">Código</th>
                    <th className="py-2.5 px-3">Código Especial GB</th>
                    <th className="py-2.5 px-3 text-right">Preço Especial GB</th>
                  </tr>
                </thead>
                <tbody>
                  {linhas.map((l, i) => (
                    <tr key={i} className="border-t border-gray-100">
                      <td className="py-2 px-3 font-bold text-gray-800">
                        {l.nome}
                        {!l.ativo && (
                          <span className="ml-2 text-[9px] font-black uppercase text-rose-500">(Inativo)</span>
                        )}
                      </td>
                      <td className="py-2 px-3 text-gray-600">{l.codigo}</td>
                      <td className="py-2 px-3 font-bold text-gray-800">{l.codigoGb}</td>
                      <td className="py-2 px-3 text-right text-gray-800">{l.preco}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        <p className="text-[9px] font-bold text-gray-500 uppercase tracking-wider mt-4 text-center">
          Filtro do cadastro: nome contém WANFLO e código especial GB preenchido
        </p>
      </div>
    </main>
  );
}
