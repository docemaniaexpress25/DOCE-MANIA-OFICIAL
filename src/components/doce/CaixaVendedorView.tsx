'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { authHeaders } from '@/services/userService';
import ConfirmModal from '@/components/doce/ConfirmModal';
// BLOCO 246: valor por extenso dos recibos (mesmo padrão do caixa do Deivid)
import { valorPorExtenso } from '@/lib/extenso';

/**
 * BLOCO 246 — CAIXA POR VENDEDOR (pedido do dono, 29/11/2026):
 *   "imagina que os vendedores trabalham recebendo dinheiro na rua a vista!
 *    quero um caixa para cada vendedor igual ao caixa do deivid, por periodo
 *    ele é fechado e zerado pelo admin! deve aparecer pagamentos a vista,
 *    dinheiro e pix. assim como um possivel venda a prazo recebida. com recibo!"
 *
 * MESMA EXPERIÊNCIA DO CAIXA DO DEIVID (CaixaFechamento 118/167/232/233/234/235),
 * agora para cada vendedor:
 *   - LOGIN VENDEDOR = tela do próprio caixa: à vista Dinheiro/Pix do período +
 *     VENDA A PRAZO RECEBIDA (boletos pagos) + RECIBO individual de cada
 *     recebimento. Sem FECHAR (quem fecha é o admin).
 *   - LOGIN ADMIN/SECRETARIO = seletor de vendedor + abas:
 *       CAIXA (simples, igual a do vendedor + botão FECHAR) e
 *       LOG (números AZUL/VERDE/A PRAZO + prazo pago/pendente + repasses com
 *       recibo + caixas fechados reutilizáveis).
 *   - FECHAR (só admin): pergunta "Deseja realmente fechar o caixa?" —
 *     confirmando, o dinheiro à vista do período SAI DA MÃO DO VENDEDOR, os
 *     contadores ZERAM (novo período) e o RECIBO DE ENTREGA numerado abre
 *     sozinho. Boletos a prazo pendentes sobrevivem (só saem quando pagos).
 *   - RECEBIDO NA RUA: lançamento manual de venda à vista avulsa ou parcela
 *     de venda a prazo recebida em Dinheiro/Pix (com recibo).
 *   - Polling de 20s ("o caixa deve sempre atualizar" — bloco 167).
 *   - SQL pendente (246): banner amigável apontando o download
 *     /bloco246-caixa-vendedor.sql — a tela continua mostrando o ledger.
 */

interface PagamentoCx {
  id: string;
  criadoEm: string;
  origem: string;
  saleId?: string | null;
  cliente?: string | null;
  vendedor?: string | null;
  metodo: string;
  valor: number;
  temComprovante?: boolean;
  detalhe?: string | null;
  usuarioNome?: string | null;
  pagoEm?: string | null;
  reciboNumero?: number | null;
}

interface FechamentoCx {
  id: string;
  vendedorNome?: string | null;
  fechadoEm: string;
  fechadoPorNome?: string | null;
  janelaInicio?: string | null;
  reciboNumero?: number | null;
  totais: { dinheiro: number; pix: number; deposito: number; total: number };
  qtdePagamentos: number;
  observacao?: string | null;
}

interface RepasseCx {
  id: string;
  reciboNumero: number;
  criadoEm: string;
  valor: number;
  forma: string;
  observacao?: string | null;
  registradoPorNome?: string | null;
  vendedorNome?: string | null;
}

interface VendedorItem {
  id: string;
  nome: string;
  rota?: string | null;
}

interface ResumoCx {
  vista: { dinheiro: number; pix: number; deposito: number; total: number; qtde: number };
  prazo: {
    geradoNoPeriodo: number; qtdeGerados: number;
    recebidoNoPeriodo: number; qtdeRecebidos: number;
    recebidosLista: { id: string; pagoEm: string; valor: number; cliente?: string | null; saleId?: string | null; reciboNumero?: number | null }[];
    pendentes: number; qtdePendentes: number;
  };
  totalGerado: number;
  recebidoNoCaixa?: number;
}

interface CaixaVendedorViewProps {
  user: { id?: string; nome?: string; role?: string; rota?: string } | any;
  showToast?: (message: string, type?: 'success' | 'error') => void;
}

// BLOCO 246: números fáceis — formato BR (1.234,56)
const fmt = (v: number) => `R$ ${Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const hora = (iso: string) => {
  const d = new Date(iso);
  return `${d.toLocaleDateString('pt-BR')} ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
};

const ORIGEM_LABEL: Record<string, { txt: string; cls: string }> = {
  VENDA: { txt: 'Venda', cls: 'bg-emerald-50 text-emerald-600' },
  ENTREGA: { txt: 'Entrega', cls: 'bg-amber-50 text-amber-600' },
  RECEBIMENTO: { txt: 'A prazo recebida', cls: 'bg-rose-50 text-rose-600' },
  PORTAL: { txt: 'Portal', cls: 'bg-violet-50 text-violet-600' },
  AJUSTE: { txt: 'Ajuste', cls: 'bg-gray-100 text-gray-500' },
};

const METODO_LABEL: Record<string, { txt: string; cls: string }> = {
  DINHEIRO: { txt: 'Dinheiro', cls: 'bg-emerald-600 text-white' },
  PIX: { txt: 'Pix', cls: 'bg-violet-600 text-white' },
  DEPOSITO: { txt: 'Depósito', cls: 'bg-slate-600 text-white' },
  BOLETO: { txt: 'Boleto', cls: 'bg-amber-500 text-white' },
};

// ---------------------------------------------------------------------------
// RECIBOS (imprimíveis em nova aba — mesmo padrão dos recibos do caixa do
// Deivid/232/234). A reimpressão é sempre a MESMA via (número sequencial do
// banco; sem a coluna, fallback determinístico pelo id).
// ---------------------------------------------------------------------------
const BASE_RECIBO_CSS = `
  * { font-family: Arial, Helvetica, sans-serif; box-sizing: border-box; }
  body { margin: 0; padding: 32px; color: #111; font-size: 14px; line-height: 1.6; }
  .box { border: 2px solid #111; border-radius: 10px; padding: 18px 22px; max-width: 720px; margin: 0 auto; }
  .topo { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 1px solid #999; padding-bottom: 10px; }
  h1 { font-size: 18px; margin: 0; text-transform: uppercase; letter-spacing: 2px; }
  .num { font-size: 16px; font-weight: bold; text-align: right; }
  .valor { font-size: 22px; font-weight: bold; margin: 16px 0 4px; }
  .ext { font-style: italic; font-size: 13px; color: #333; }
  p { margin: 10px 0; text-align: justify; }
  .ref { background: #f6f6f6; border-radius: 8px; padding: 10px 12px; font-size: 13px; }
  .assin { display: flex; gap: 60px; margin-top: 60px; max-width: 720px; margin-left: auto; margin-right: auto; }
  .assin div { flex: 1; border-top: 1px solid #111; padding-top: 6px; text-align: center; font-size: 12px; }
  .rodape { max-width: 720px; margin: 26px auto 0; font-size: 10px; color: #777; text-align: center; }
  @media print { body { padding: 12mm; } }
`;

const abrirReciboHtml = (titulo: string, html: string, showToast?: (m: string, t?: 'success' | 'error') => void) => {
  const w = window.open('', '_blank');
  if (!w) {
    showToast?.('Libere o pop-up para imprimir o recibo.', 'error');
    return;
  }
  w.document.write(html);
  w.document.close();
  void titulo;
};

const CaixaVendedorView: React.FC<CaixaVendedorViewProps> = ({ user, showToast }) => {
  const perfil = String(user?.role || '').toUpperCase();
  const eGestor = perfil === 'ADMIN' || perfil === 'SECRETARIO';
  const eVendedor = perfil === 'VENDEDOR';

  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);

  // Vendedores (seletor do gestor) + vendedor atual do caixa
  const [vendedores, setVendedores] = useState<VendedorItem[]>([]);
  const [vendedorSel, setVendedorSel] = useState<string>(''); // '' = primeira carga
  const [vendedorAtual, setVendedorAtual] = useState<VendedorItem | null>(null);

  // Caixa aberto
  const [pagamentos, setPagamentos] = useState<PagamentoCx[]>([]);
  const [boletosPendentes, setBoletosPendentes] = useState<PagamentoCx[]>([]);
  const [totais, setTotais] = useState({ dinheiro: 0, pix: 0, deposito: 0, total: 0 });
  const [desde, setDesde] = useState<string | null>(null);
  const [atualizadoEm, setAtualizadoEm] = useState<Date | null>(null);

  // BLOCO 233 (por vendedor): AZUL / VERDE / A PRAZO
  const [resumo, setResumo] = useState<ResumoCx | null>(null);

  // Histórico + repasses + flags de SQL
  const [historico, setHistorico] = useState<FechamentoCx[]>([]);
  const [repasses, setRepasses] = useState<RepasseCx[]>([]);
  const [sql246Ok, setSql246Ok] = useState(true);
  const [repassesSqlOk, setRepassesSqlOk] = useState(true);

  // BLOCO 235 (por vendedor): abas CAIXA (simples) e LOG (gerencial)
  const [aba, setAba] = useState<'CAIXA' | 'LOG'>('CAIXA');

  // FECHAR (admin) — pergunta antes (233)
  const [modalFechar, setModalFechar] = useState(false);
  const [obs, setObs] = useState('');
  const [fechando, setFechando] = useState(false);

  // RECEBIDO NA RUA (lançamento manual)
  const [modalLanc, setModalLanc] = useState(false);
  const [lancTipo, setLancTipo] = useState<'AVISTA' | 'PRAZO'>('AVISTA');
  const [lancMetodo, setLancMetodo] = useState<'DINHEIRO' | 'PIX' | 'DEPOSITO'>('DINHEIRO');
  const [lancValor, setLancValor] = useState('');
  const [lancCliente, setLancCliente] = useState('');
  const [lancObs, setLancObs] = useState('');
  const [lancando, setLancando] = useState(false);

  // REPASSE (admin paga ao vendedor) — 232 por vendedor
  const [modalRep, setModalRep] = useState(false);
  const [repValor, setRepValor] = useState('');
  const [repForma, setRepForma] = useState<'DINHEIRO' | 'PIX'>('DINHEIRO');
  const [repObs, setRepObs] = useState('');
  const [registrandoRep, setRegistrandoRep] = useState(false);

  // EXCLUIR (admin/secretario) — correção do ledger aberto (124)
  const [excluirAlvo, setExcluirAlvo] = useState<PagamentoCx | null>(null);
  const [excluindo, setExcluindo] = useState(false);

  // Filtro do LOG de recebidos (233)
  const [filtroRecebidos, setFiltroRecebidos] = useState<'TUDO' | 'DINHEIRO' | 'PIX' | 'PRAZO'>('TUDO');

  const precisaEscolher = !eVendedor && !vendedorAtual;

  // -------------------------------------------------------------------------
  // CARGA: GET /api/caixa-vendedor (vendedor logado = próprio; gestor usa o
  // vendedorSel; primeira carga do gestor devolve a lista p/ o seletor).
  // -------------------------------------------------------------------------
  // BLOCO 249: `forcar` usa cache:'reload' — depois de POST (fechar/lancar/
  // repasse/excluir) o GET tem que ignorar a cópia do browser (max-age do
  // httpLeve) e buscar fresco; o poll de rotina segue usando o cache.
  const carregar = useCallback(async (silencioso = false, alvoId?: string, forcar = false) => {
    if (!silencioso) setCarregando(true);
    setErro(null);
    try {
      const qs = alvoId ? `?vendedorId=${encodeURIComponent(alvoId)}` : '';
      const res = await fetch(`/api/caixa-vendedor${qs}`, { headers: { ...authHeaders() }, ...(forcar ? { cache: 'reload' as const } : {}) });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.ok) {
        setErro(String(d?.error || 'Nao foi possivel carregar o caixa do vendedor.'));
        if (!silencioso) {
          setPagamentos([]);
          setHistorico([]);
        }
        return;
      }
      setSql246Ok(d.sql246Ok !== false);
      setRepassesSqlOk(d.repassesSqlOk !== false);
      if (Array.isArray(d.vendedores)) setVendedores(d.vendedores as VendedorItem[]);

      // Primeira carga do gestor (sem vendedor escolhido): escolhe o 1º e refaz
      if (d.precisaEscolher) {
        const primeiro = (d.vendedores as VendedorItem[] | undefined)?.[0];
        if (primeiro) {
          setVendedorSel(primeiro.id);
          void carregar(silencioso, primeiro.id);
          return;
        }
        setCarregando(false);
        return;
      }

      setVendedorAtual(d.vendedor || null);
      setPagamentos((d.aberto?.pagamentos as PagamentoCx[]) || []);
      setBoletosPendentes((d.aberto?.boletosPendentes as PagamentoCx[]) || []);
      setTotais(d.aberto?.totais || { dinheiro: 0, pix: 0, deposito: 0, total: 0 });
      setDesde(d.aberto?.desde || null);
      setResumo((d.resumo as ResumoCx) || null);
      setHistorico((d.historico as FechamentoCx[]) || []);
      setRepasses((d.repasses as RepasseCx[]) || []);
      setAtualizadoEm(new Date());
    } catch {
      if (!silencioso) setErro('Sem conexao para carregar o caixa do vendedor.');
    } finally {
      if (!silencioso) setCarregando(false);
    }
  }, []);

  // Primeira carga + troca de vendedor no seletor
  useEffect(() => {
    if (eVendedor) {
      void carregar();
    } else if (vendedorSel) {
      void carregar(false, vendedorSel);
    } else {
      void carregar(); // devolve a lista p/ escolher
    }
  }, [eVendedor, vendedorSel, carregar]);

  // BLOCO 167 ("o caixa deve sempre atualizar"): polling + voltar pra aba.
  // BLOCO 248 (plano free): 20s → 60s + pula com a aba em background; com o
  // cache leve 45s + max-age no browser (BLOCO 249) a rodada custa quase zero.
  useEffect(() => {
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (eVendedor || vendedorSel) void carregar(true, eVendedor ? undefined : vendedorSel);
    }, 60_000);
    const aoVoltar = () => {
      if (document.visibilityState === 'visible' && (eVendedor || vendedorSel)) {
        void carregar(true, eVendedor ? undefined : vendedorSel);
      }
    };
    document.addEventListener('visibilitychange', aoVoltar);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', aoVoltar);
    };
  }, [carregar, eVendedor, vendedorSel]);

  // -------------------------------------------------------------------------
  // RECIBO 1 — individual do recebimento na rua (por linha do caixa)
  // -------------------------------------------------------------------------
  const numRecibo = (reciboNumero?: number | null, id?: string | null): string => {
    if (reciboNumero) return String(reciboNumero).padStart(6, '0');
    const seed = String(id || '').replace(/\D/g, '');
    return (seed || '0').slice(0, 6).padStart(6, '0');
  };

  const abrirReciboLancamento = (p: PagamentoCx) => {
    const esc = (s: unknown) => String(s ?? '').replace(/</g, '&lt;');
    const v = Number(p.valor || 0);
    const ext = valorPorExtenso(v);
    const d = new Date(p.criadoEm);
    const dataBR = `${d.toLocaleDateString('pt-BR')} ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
    const num = numRecibo(p.reciboNumero, p.id);
    const formaTxt = String(p.metodo || '') === 'PIX' ? 'Pix' : String(p.metodo || '') === 'DEPOSITO' ? 'Depósito' : 'em dinheiro';
    const clienteTxt = esc(p.cliente || 'cliente avulso');
    const vendedorTxt = esc(p.vendedor || vendedorAtual?.nome || '');
    const origemTxt =
      p.origem === 'RECEBIMENTO'
        ? 'parcela de VENDA A PRAZO recebida'
        : p.origem === 'AJUSTE'
          ? 'ajuste de caixa registrado pelo admin'
          : 'venda à vista recebida';
    const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Recibo nº ${num} — Recebimento</title>
<style>${BASE_RECIBO_CSS}</style></head><body>
<div class="box">
  <div class="topo">
    <div><h1>RECIBO</h1><p style="margin:2px 0 0;font-size:12px">Recebimento — caixa do vendedor</p></div>
    <div class="num">Nº ${num}<br><span style="font-size:11px;color:#555">${esc(dataBR)}</span></div>
  </div>
  <p class="valor">R$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
  <p class="ext">(${esc(ext)})</p>
  <p>Recebemos de <b>${clienteTxt}</b> a quantia acima, referente à <b>${esc(origemTxt)}</b> pelo vendedor <b>${vendedorTxt}</b> na rua.</p>
  <div class="ref"><b>Forma:</b> ${esc(formaTxt)}${p.detalhe ? `<br><b>Referência:</b> ${esc(p.detalhe)}` : ''}${p.saleId ? `<br><b>Venda:</b> ${esc(String(p.saleId).slice(0, 8).toUpperCase())}` : ''}</div>
</div>
<div class="assin"><div>Quem recebeu<br><b>${vendedorTxt}</b></div><div>Quem pagou<br><b>${clienteTxt}</b></div></div>
<p class="rodape">Recibo registrado no sistema (caixa por vendedor — BLOCO 246). Reimpressão desta via é sempre a mesma do recibo nº ${num}.</p>
<script>window.onload = () => { try { window.print(); } catch (e) {} };</script>
</body></html>`;
    abrirReciboHtml(`Recibo ${num}`, html, showToast);
  };

  // -------------------------------------------------------------------------
  // RECIBO 2 — de ENTREGA do fechamento (234 por vendedor)
  // -------------------------------------------------------------------------
  const abrirReciboEntrega = (f: {
    id?: string; reciboNumero?: number | null; fechadoEm: string; janelaInicio?: string | null;
    dinheiro: number; pix: number; deposito?: number; total: number; qtde?: number;
    fechadoPorNome?: string | null; vendedorNome?: string | null;
  }) => {
    const esc = (s: unknown) => String(s ?? '').replace(/</g, '&lt;');
    const num = numRecibo(f.reciboNumero, f.id);
    const v = Number(f.total || 0);
    const ext = valorPorExtenso(v);
    const fim = new Date(f.fechadoEm);
    const fimBR = `${fim.toLocaleDateString('pt-BR')} ${fim.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
    const ini = f.janelaInicio ? new Date(f.janelaInicio) : null;
    const iniBR = ini ? `${ini.toLocaleDateString('pt-BR')} ${ini.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` : null;
    const periodoTxt = iniBR ? `no período de ${iniBR} até ${fimBR}` : `até ${fimBR}`;
    const recebidoPor = esc(f.fechadoPorNome || user?.nome || 'Admin');
    const quemEntregou = esc(f.vendedorNome || vendedorAtual?.nome || 'Vendedor');
    const formasTxt = [
      `Dinheiro ${fmt(Number(f.dinheiro || 0))}`,
      `Pix ${fmt(Number(f.pix || 0))}`,
      ...(Number(f.deposito || 0) > 0 ? [`Depósito ${fmt(Number(f.deposito || 0))}`] : []),
    ].join(' · ');
    const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Recibo de entrega do caixa nº ${num}</title>
<style>${BASE_RECIBO_CSS}</style></head><body>
<div class="box">
  <div class="topo">
    <div><h1>Recibo de Entrega</h1><p style="margin:2px 0 0;font-size:12px">Fechamento do caixa do vendedor</p></div>
    <div class="num">Nº ${num}<br><span style="font-size:11px;color:#555">${esc(fimBR)}</span></div>
  </div>
  <p class="valor">R$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
  <p class="ext">(${esc(ext)})</p>
  <p>Recebemos de <b>${quemEntregou}</b> a quantia total acima, referente à <b>ENTREGA DO DINHEIRO DO CAIXA</b> — recebimentos à vista em Dinheiro e Pix ${esc(periodoTxt)}. Com este fechamento, os contadores do caixa do vendedor ZERAM e o valor passa para o caixa da empresa.</p>
  <div class="ref"><b>Formas recebidas:</b> ${esc(formasTxt)}<br><b>Recebimentos à vista:</b> ${Number(f.qtde || 0)}</div>
</div>
<div class="assin"><div>Quem entregou<br><b>${quemEntregou}</b></div><div>Quem recebeu<br><b>${recebidoPor}</b></div></div>
<p class="rodape">Recibo gerado pelo fechamento do caixa no sistema. Reimpressão desta via é sempre a mesma do recibo nº ${num}.</p>
<script>window.onload = () => { try { window.print(); } catch (e) {} };</script>
</body></html>`;
    abrirReciboHtml(`Recibo entrega ${num}`, html, showToast);
  };

  // -------------------------------------------------------------------------
  // RECIBO 3 — do repasse (pagamento do admin ao vendedor — 232 por vendedor)
  // -------------------------------------------------------------------------
  const abrirReciboRepasse = (r: RepasseCx) => {
    const esc = (s: unknown) => String(s ?? '').replace(/</g, '&lt;');
    const v = Number(r.valor) || 0;
    const ext = valorPorExtenso(v);
    const d = new Date(r.criadoEm);
    const dataBR = `${d.toLocaleDateString('pt-BR')} ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
    const num = String(r.reciboNumero || 0).padStart(6, '0');
    const formaTxt = String(r.forma || 'DINHEIRO') === 'PIX' ? 'Pix' : 'Dinheiro';
    const pagouPor = esc(r.registradoPorNome || user?.nome || 'Admin');
    const vendedorTxt = esc(r.vendedorNome || vendedorAtual?.nome || '');
    const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Recibo nº ${num} — Pagamento ao vendedor</title>
<style>${BASE_RECIBO_CSS}</style></head><body>
<div class="box">
  <div class="topo">
    <div><h1>RECIBO</h1><p style="margin:2px 0 0;font-size:12px">Pagamento ao vendedor</p></div>
    <div class="num">Nº ${num}<br><span style="font-size:11px;color:#555">${esc(dataBR)}</span></div>
  </div>
  <p class="valor">R$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
  <p class="ext">(${esc(ext)})</p>
  <p>Recebemos de <b>DOCE MANIA EXPRESS</b> a quantia acima, referente ao pagamento do repasse das vendas do caixa do vendedor <b>${vendedorTxt}</b>.</p>
  <div class="ref"><b>Forma do pagamento:</b> ${esc(formaTxt)}${r.observacao ? `<br><b>Referência:</b> ${esc(r.observacao)}` : ''}</div>
</div>
<div class="assin"><div>Quem recebeu<br><b>${vendedorTxt}</b></div><div>Quem pagou<br><b>${pagouPor}</b></div></div>
<p class="rodape">Recibo registrado no sistema (caixa por vendedor — BLOCO 246). Reimpressão desta via é sempre a mesma do recibo nº ${num}.</p>
<script>window.onload = () => { try { window.print(); } catch (e) {} };</script>
</body></html>`;
    abrirReciboHtml(`Recibo repasse ${num}`, html, showToast);
  };

  // -------------------------------------------------------------------------
  // AÇÕES
  // -------------------------------------------------------------------------
  const fecharCaixa = async () => {
    if (!vendedorAtual) return;
    setFechando(true);
    try {
      const res = await fetch('/api/caixa-vendedor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ acao: 'FECHAR', vendedorId: vendedorAtual.id, observacao: obs }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.ok) {
        showToast?.(String(d?.error || 'Nao foi possivel fechar o caixa.'), 'error');
        return;
      }
      const bp = d.boletosPendentes as { qtde: number; valor: number } | undefined;
      showToast?.(
        `Caixa de ${vendedorAtual.nome} fechado — ${fmt(d.fechamento?.totalGeral || 0)} à vista entregues ao caixa da empresa`
        + (bp && bp.qtde > 0 ? ` · A prazo ${fmt(bp.valor)} (${bp.qtde}) continua pendente até o pagamento` : ''),
        'success'
      );
      setModalFechar(false);
      setObs('');
      // BLOCO 234 (por vendedor): o RECIBO DE ENTREGA abre sozinho no fechamento
      if (d.fechamento) abrirReciboEntrega(d.fechamento);
      void carregar(true, vendedorAtual.id, true); // BLOCO 249: fresco
    } catch {
      showToast?.('Sem conexao para fechar o caixa.', 'error');
    } finally {
      setFechando(false);
    }
  };

  const registrarLancamento = async () => {
    const valorNum = Math.round(parseFloat(String(lancValor).replace(/[^0-9,\.]/g, '').replace(',', '.')) * 100) / 100;
    if (!(valorNum > 0)) {
      showToast?.('Digite o valor recebido antes de registrar.', 'error');
      return;
    }
    if (!eVendedor && !vendedorAtual) {
      showToast?.('Escolha o vendedor do caixa.', 'error');
      return;
    }
    setLancando(true);
    try {
      const res = await fetch('/api/caixa-vendedor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({
          acao: 'REGISTRAR',
          vendedorId: eVendedor ? undefined : vendedorAtual?.id,
          tipo: lancTipo,
          metodo: lancMetodo,
          valor: valorNum,
          cliente: lancCliente.trim() || null,
          detalhe: lancObs.trim() || null,
        }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.ok) {
        showToast?.(String(d?.error || 'Nao foi possivel registrar o recebimento.'), 'error');
        return;
      }
      showToast?.('Recebimento registrado no caixa e recibo disponível.', 'success');
      setModalLanc(false);
      setLancValor('');
      setLancCliente('');
      setLancObs('');
      void carregar(true, eVendedor ? undefined : vendedorAtual?.id, true); // BLOCO 249: fresco
    } catch {
      showToast?.('Sem conexao para registrar o recebimento.', 'error');
    } finally {
      setLancando(false);
    }
  };

  const registrarRepasse = async () => {
    const valorNum = Math.round(parseFloat(String(repValor).replace(/[^0-9,\.]/g, '').replace(',', '.')) * 100) / 100;
    if (!(valorNum > 0)) {
      showToast?.('Digite o valor do pagamento antes de registrar.', 'error');
      return;
    }
    if (!vendedorAtual) return;
    setRegistrandoRep(true);
    try {
      const res = await fetch('/api/caixa-vendedor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ acao: 'REPASSE', vendedorId: vendedorAtual.id, valor: valorNum, forma: repForma, observacao: repObs }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.ok) {
        showToast?.(String(d?.error || 'Nao foi possivel registrar o pagamento.'), 'error');
        return;
      }
      showToast?.(`Pagamento registrado — recibo nº ${String(d.repasse?.reciboNumero || 0).padStart(6, '0')}`, 'success');
      setModalRep(false);
      setRepValor('');
      setRepObs('');
      if (d.repasse) abrirReciboRepasse({ ...(d.repasse as RepasseCx), vendedorNome: vendedorAtual.nome });
      void carregar(true, vendedorAtual.id, true); // BLOCO 249: fresco
    } catch {
      showToast?.('Sem conexao para registrar o pagamento.', 'error');
    } finally {
      setRegistrandoRep(false);
    }
  };

  const excluirLancamento = async () => {
    if (!excluirAlvo) return;
    setExcluindo(true);
    try {
      const res = await fetch('/api/caixa-vendedor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ acao: 'EXCLUIR', id: excluirAlvo.id }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.ok) {
        showToast?.(String(d?.error || 'Nao foi possivel excluir o registro.'), 'error');
        return;
      }
      showToast?.('Registro excluído do caixa (a venda não é tocada).', 'success');
      setExcluirAlvo(null);
      void carregar(true, eVendedor ? undefined : vendedorAtual?.id, true); // BLOCO 249: fresco
    } catch {
      showToast?.('Sem conexao para excluir o registro.', 'error');
    } finally {
      setExcluindo(false);
    }
  };

  // -------------------------------------------------------------------------
  // DERIVADOS (233 por vendedor): à vista / verde / a prazo
  // -------------------------------------------------------------------------
  const avistaTotal = totais.total;
  const aprazoPend = resumo ? resumo.prazo.pendentes : boletosPendentes.reduce((a, b) => a + Number(b.valor || 0), 0);
  const qtdeAprazoPend = resumo ? resumo.prazo.qtdePendentes : boletosPendentes.length;
  const prazoPago = resumo ? resumo.prazo.recebidoNoPeriodo : 0;
  const qtdePrazoPago = resumo ? resumo.prazo.qtdeRecebidos : 0;

  // Lista unificada de RECEBIDOS (à vista + prazo pago) — LOG (233)
  const recebidos: (PagamentoCx | { key: string; tipo: 'PRAZOPAGO'; metodo: string; id: string; valor: number; cliente?: string | null; criadoEm: string; origem: string; reciboNumero?: number | null; detalhe?: string | null })[] = useMemo(() => {
    const lista: any[] = pagamentos.map((p) => ({ ...p, key: `v-${p.id}` }));
    for (const b of resumo?.prazo.recebidosLista || []) {
      lista.push({
        key: `b-${b.id}`,
        tipo: 'PRAZOPAGO',
        metodo: 'BOLETO',
        id: b.id,
        valor: b.valor,
        cliente: b.cliente,
        criadoEm: b.pagoEm,
        origem: 'VENDA',
        detalhe: 'Venda a prazo — boleto PAGO (baixa automática)',
        reciboNumero: b.reciboNumero,
      });
    }
    lista.sort((a, b) => String(b.criadoEm).localeCompare(String(a.criadoEm)));
    if (filtroRecebidos === 'TUDO') return lista;
    if (filtroRecebidos === 'PRAZO') return lista.filter((x) => x.metodo === 'BOLETO');
    return lista.filter((x) => x.metodo === filtroRecebidos);
  }, [pagamentos, resumo, filtroRecebidos]);

  // -------------------------------------------------------------------------
  // COMPONENTES DE TELA
  // -------------------------------------------------------------------------
  const CardValor = ({ titulo, valor, cor, qtde }: { titulo: string; valor: number; cor: string; qtde?: number }) => (
    <div className={`${cor} rounded-2xl p-4 flex-1 min-w-0`}>
      <p className="text-[9px] font-black uppercase tracking-wide opacity-70">{titulo}</p>
      <p className="text-xl sm:text-2xl font-black truncate">{fmt(valor)}</p>
      {typeof qtde === 'number' && <p className="text-[9px] font-bold opacity-60 mt-0.5">{qtde} recebimento{qtde === 1 ? '' : 's'}</p>}
    </div>
  );

  const LinhaPagamento = ({ p, podeRecibo = true }: { p: PagamentoCx; podeRecibo?: boolean }) => {
    const om = ORIGEM_LABEL[String(p.origem || '').toUpperCase()] || ORIGEM_LABEL.AJUSTE;
    const mm = METODO_LABEL[String(p.metodo || '').toUpperCase()] || METODO_LABEL.DINHEIRO;
    return (
      <div className="flex items-center gap-2 py-2 border-b border-gray-50 last:border-0">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className={`px-1.5 py-0.5 rounded-full text-[8px] font-black ${mm.cls}`}>{mm.txt}</span>
            <span className={`px-1.5 py-0.5 rounded-full text-[8px] font-black ${om.cls}`}>{om.txt}</span>
            <span className="text-[9px] font-bold text-gray-400">{hora(p.criadoEm)}</span>
          </div>
          <p className="text-[11px] font-bold text-gray-700 truncate mt-0.5">
            {p.cliente || 'Cliente avulso'}
            {p.detalhe ? <span className="font-semibold text-gray-400"> · {p.detalhe}</span> : null}
          </p>
        </div>
        <span className="text-sm font-black text-gray-800 whitespace-nowrap">{fmt(p.valor)}</span>
        <div className="flex items-center gap-1">
          {podeRecibo && (
            <button
              onClick={() => abrirReciboLancamento(p)}
              className="px-2 py-1 rounded-lg bg-gray-100 text-gray-600 text-[9px] font-black hover:bg-gray-200 transition-colors"
              title="Imprimir recibo deste recebimento"
            >
              <i className="fa-solid fa-receipt mr-1"></i>RECIBO
            </button>
          )}
          {eGestor && (
            <button
              onClick={() => setExcluirAlvo(p)}
              className="px-2 py-1 rounded-lg bg-rose-50 text-rose-500 text-[9px] font-black hover:bg-rose-100 transition-colors"
              title="Excluir registro errado do caixa (a venda não é tocada)"
            >
              <i className="fa-solid fa-trash"></i>
            </button>
          )}
        </div>
      </div>
    );
  };

  const CardFechamento = ({ f }: { f: FechamentoCx }) => (
    <div className="border border-gray-100 rounded-2xl p-3 bg-white">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[10px] font-black text-gray-500 uppercase">Caixa fechado {hora(f.fechadoEm)}</p>
          <p className="text-[9px] font-bold text-gray-400">
            Período: {f.janelaInicio ? `${hora(f.janelaInicio)} → ${hora(f.fechadoEm)}` : 'início → ' + hora(f.fechadoEm)}
            {' · '}{f.qtdePagamentos} recebimento{f.qtdePagamentos === 1 ? '' : 's'}
            {f.fechadoPorNome ? ` · fechado por ${f.fechadoPorNome}` : ''}
          </p>
          <p className="text-[9px] font-bold text-gray-400">
            Dinheiro {fmt(f.totais.dinheiro)} · Pix {fmt(f.totais.pix)}
            {f.totais.deposito > 0 ? ` · Depósito ${fmt(f.totais.deposito)}` : ''}
          </p>
          {f.observacao ? <p className="text-[9px] font-semibold text-gray-400 italic truncate">{f.observacao}</p> : null}
        </div>
        <div className="text-right shrink-0">
          <p className="text-base font-black text-gray-800">{fmt(f.totais.total)}</p>
          <button
            onClick={() => abrirReciboEntrega({ id: f.id, reciboNumero: f.reciboNumero, fechadoEm: f.fechadoEm, janelaInicio: f.janelaInicio, dinheiro: f.totais.dinheiro, pix: f.totais.pix, deposito: f.totais.deposito, total: f.totais.total, qtde: f.qtdePagamentos, fechadoPorNome: f.fechadoPorNome, vendedorNome: f.vendedorNome || vendedorAtual?.nome })}
            className="mt-1 px-2 py-1 rounded-lg bg-gray-100 text-gray-600 text-[9px] font-black hover:bg-gray-200 transition-colors"
          >
            <i className="fa-solid fa-receipt mr-1"></i>RECIBO {String(f.reciboNumero || 0).padStart(6, '0')}
          </button>
        </div>
      </div>
    </div>
  );

  // -------------------------------------------------------------------------
  // RENDER
  // -------------------------------------------------------------------------
  return (
    <div className="p-3 sm:p-4 space-y-4 max-w-3xl mx-auto pb-24">
      {/* Cabeçalho + seletor de vendedor (gestor) */}
      <header className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h2 className="text-lg font-black text-gray-800 flex items-center gap-2">
            <i className="fa-solid fa-cash-register text-emerald-600"></i>
            Caixa {vendedorAtual ? `— ${vendedorAtual.nome}` : eVendedor ? '' : 'do Vendedor'}
            {vendedorAtual?.rota ? <span className="text-[10px] font-black text-gray-400">{vendedorAtual.rota}</span> : null}
          </h2>
          <p className="text-[10px] font-bold text-gray-400">
            {eVendedor
              ? 'Seu caixa na rua: Dinheiro, Pix e venda a prazo recebida — com recibo.'
              : 'Um caixa por vendedor — igual ao caixa do Deivid. O admin fecha e zera o período.'}
          </p>
        </div>
        {eGestor && (
          <select
            value={vendedorSel}
            onChange={(e) => { setVendedorSel(e.target.value); setAba('CAIXA'); }}
            className="px-3 py-2 rounded-xl border border-gray-200 bg-white text-xs font-bold text-gray-700 max-w-[60vw]"
            aria-label="Escolher vendedor do caixa"
          >
            {vendedores.length === 0 && <option value="">Carregando vendedores...</option>}
            {vendedores.map((v) => (
              <option key={v.id} value={v.id}>{v.nome}{v.rota ? ` — ${v.rota}` : ''}</option>
            ))}
          </select>
        )}
      </header>

      {/* SQL 246 pendente */}
      {!sql246Ok && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3 text-[10px] font-bold text-amber-700 leading-snug">
          <i className="fa-solid fa-database mr-1"></i>
          Banco desatualizado: para FECHAR o caixa por vendedor (e gerar os recibos numerados de entrega), rode o SQL do Bloco 246 no Supabase — baixe em <b>/bloco246-caixa-vendedor.sql</b>. Enquanto isso, os recebimentos continuam entrando normalmente aqui.
        </div>
      )}
      {!repassesSqlOk && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3 text-[10px] font-bold text-amber-700 leading-snug">
          <i className="fa-solid fa-database mr-1"></i>
          Repasses ao vendedor precisam do SQL do Bloco 246 rodado no Supabase.
        </div>
      )}

      {erro && (
        <div className="bg-rose-50 border border-rose-100 rounded-2xl p-3 text-[10px] font-bold text-rose-600">{erro}</div>
      )}

      {carregando && !vendedorAtual && !erro ? (
        <div className="py-16 text-center text-gray-400">
          <i className="fa-solid fa-circle-notch fa-spin text-2xl"></i>
          <p className="text-[10px] font-bold mt-2 uppercase">Carregando caixa...</p>
        </div>
      ) : precisaEscolher ? (
        <div className="py-12 text-center text-gray-400">
          <i className="fa-solid fa-user-check text-2xl"></i>
          <p className="text-[10px] font-bold mt-2 uppercase">Escolha um vendedor acima</p>
        </div>
      ) : (
        <>
          {/* Abas do gestor (235 por vendedor) */}
          {eGestor && (
            <div className="flex gap-2">
              <button
                onClick={() => setAba('CAIXA')}
                className={`flex-1 py-2.5 rounded-xl text-[11px] font-black transition-colors ${aba === 'CAIXA' ? 'bg-gray-800 text-white' : 'bg-gray-100 text-gray-500 hover:bg-gray-200'}`}
              >
                <i className="fa-solid fa-cash-register mr-1.5"></i>CAIXA
              </button>
              <button
                onClick={() => setAba('LOG')}
                className={`flex-1 py-2.5 rounded-xl text-[11px] font-black transition-colors ${aba === 'LOG' ? 'bg-gray-800 text-white' : 'bg-gray-100 text-gray-500 hover:bg-gray-200'}`}
              >
                <i className="fa-solid fa-clipboard-list mr-1.5"></i>LOG DE RECEBIMENTOS
              </button>
            </div>
          )}

          {/* ===================== ABA CAIXA (simples) ===================== */}
          {aba === 'CAIXA' && (
            <div className="space-y-4">
              {/* Período */}
              <div className="flex items-center justify-between text-[10px] font-bold text-gray-400">
                <span>
                  Período: {desde ? `${hora(desde)} →` : 'início →'} agora
                  {atualizadoEm ? ` · atualizado ${atualizadoEm.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}` : ''}
                </span>
              </div>

              {/* Cards — pagamentos à vista (dinheiro/pix) */}
              <div className="flex gap-2 sm:gap-3">
                <CardValor titulo="Dinheiro na mão" valor={totais.dinheiro} cor="bg-emerald-50 text-emerald-700" />
                <CardValor titulo="Pix" valor={totais.pix} cor="bg-violet-50 text-violet-700" />
                {totais.deposito > 0 && <CardValor titulo="Depósito" valor={totais.deposito} cor="bg-slate-100 text-slate-700" />}
                <CardValor titulo="Total à vista do período" valor={avistaTotal} cor="bg-gray-800 text-white" qtde={pagamentos.length} />
              </div>

              {/* Venda a prazo recebida no período (pedido do dono) */}
              <div className="bg-amber-50 rounded-2xl p-4">
                <div className="flex items-center justify-between">
                  <p className="text-[10px] font-black text-amber-700 uppercase">Venda a prazo recebida (boleto pago)</p>
                  <p className="text-sm font-black text-amber-700">{fmt(prazoPago)} <span className="text-[9px] font-bold opacity-60">{qtdePrazoPago} baixa{qtdePrazoPago === 1 ? '' : 's'}</span></p>
                </div>
                {(resumo?.prazo.recebidosLista || []).length > 0 && (
                  <div className="mt-2 max-h-40 overflow-y-auto">
                    {resumo!.prazo.recebidosLista.map((b) => (
                      <div key={b.id} className="flex items-center gap-2 py-1.5 border-b border-amber-100/60 last:border-0">
                        <div className="flex-1 min-w-0">
                          <p className="text-[11px] font-bold text-gray-700 truncate">{b.cliente || 'Cliente avulso'}</p>
                          <p className="text-[9px] font-bold text-amber-500">{hora(b.pagoEm)}</p>
                        </div>
                        <span className="text-xs font-black text-amber-700">{fmt(b.valor)}</span>
                        <button
                          onClick={() => abrirReciboLancamento({ id: b.id, criadoEm: b.pagoEm, origem: 'RECEBIMENTO', metodo: 'BOLETO', valor: b.valor, cliente: b.cliente, detalhe: 'Venda a prazo — boleto PAGO', reciboNumero: b.reciboNumero, vendedor: vendedorAtual?.nome })}
                          className="px-2 py-1 rounded-lg bg-white text-amber-600 text-[9px] font-black hover:bg-amber-100 transition-colors"
                        >
                          <i className="fa-solid fa-receipt mr-1"></i>RECIBO
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {(resumo?.prazo.recebidosLista || []).length === 0 && (
                  <p className="text-[9px] font-bold text-amber-500/80 mt-1">Nenhuma parcela a prazo recebida no período ainda.</p>
                )}
              </div>

              {/* Ações */}
              <div className="flex gap-2">
                <button
                  onClick={() => setModalLanc(true)}
                  className="flex-1 py-3 rounded-2xl bg-emerald-600 text-white text-xs font-black hover:bg-emerald-700 transition-colors"
                >
                  <i className="fa-solid fa-hand-holding-dollar mr-1.5"></i>RECEBI NA RUA
                </button>
                {eGestor && (
                  <button
                    onClick={() => setModalFechar(true)}
                    disabled={!sql246Ok}
                    className="flex-1 py-3 rounded-2xl bg-gray-800 text-white text-xs font-black hover:bg-gray-900 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    title={!sql246Ok ? 'Rode o SQL do Bloco 246 para fechar' : 'Fecha o caixa do período, zera os contadores e gera o recibo de entrega'}
                  >
                    <i className="fa-solid fa-lock mr-1.5"></i>FECHAR CAIXA
                  </button>
                )}
              </div>

              {/* Lista das entradas à vista do período */}
              <div className="bg-white border border-gray-100 rounded-2xl p-4">
                <p className="text-[10px] font-black text-gray-500 uppercase mb-1">Entradas à vista do período (Dinheiro + Pix{totais.deposito > 0 ? ' + Depósito' : ''})</p>
                {pagamentos.length === 0 ? (
                  <p className="text-[10px] font-bold text-gray-400 py-4 text-center">Caixa zerado — nada recebido à vista ainda neste período.</p>
                ) : (
                  <div className="max-h-96 overflow-y-auto">
                    {pagamentos.slice().reverse().map((p) => <LinhaPagamento key={p.id} p={p} />)}
                  </div>
                )}
              </div>

              {/* Histórico de fechamentos do vendedor */}
              {historico.length > 0 && (
                <div className="space-y-2">
                  <p className="text-[10px] font-black text-gray-500 uppercase">Caixas fechados (recibo de entrega reimprimível)</p>
                  {historico.map((f) => <CardFechamento key={f.id} f={f} />)}
                </div>
              )}
            </div>
          )}

          {/* ===================== ABA LOG (gerencial) ===================== */}
          {aba === 'LOG' && eGestor && (
            <div className="space-y-4">
              {/* BLOCO 233 por vendedor — a LINHA DO CAIXA */}
              <div className="bg-white border border-gray-100 rounded-2xl p-4 space-y-2">
                <p className="text-[10px] font-black text-gray-400 uppercase">A linha do caixa de {vendedorAtual?.nome || 'vendedor'}</p>
                <div className="flex items-baseline justify-between">
                  <span className="text-[10px] font-black text-blue-500 uppercase">Total gerado (à vista + a prazo do período)</span>
                  <span className="text-lg font-black text-blue-500">{fmt(resumo?.totalGerado || avistaTotal)}</span>
                </div>
                <div className="flex items-baseline justify-between">
                  <span className="text-[10px] font-black text-emerald-600 uppercase">Recebido no caixa (à vista do período)</span>
                  <span className="text-lg font-black text-emerald-600">{fmt(resumo?.recebidoNoCaixa ?? avistaTotal)}</span>
                </div>
                <div className="flex items-baseline justify-between">
                  <span className="text-[10px] font-black text-amber-500 uppercase">A prazo ainda pendente (todos os períodos)</span>
                  <span className="text-lg font-black text-amber-500">{fmt(aprazoPend)} <span className="text-[9px] font-bold opacity-60">{qtdeAprazoPend} boleto{qtdeAprazoPend === 1 ? '' : 's'}</span></span>
                </div>
              </div>

              {/* Recebidos: à vista + prazo pago, com filtro */}
              <div className="bg-white border border-gray-100 rounded-2xl p-4">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <p className="text-[10px] font-black text-gray-500 uppercase">Log de recebimentos (à vista + prazo pago)</p>
                  <div className="flex gap-1">
                    {(['TUDO', 'DINHEIRO', 'PIX', 'PRAZO'] as const).map((f) => (
                      <button
                        key={f}
                        onClick={() => setFiltroRecebidos(f)}
                        className={`px-2 py-1 rounded-lg text-[9px] font-black transition-colors ${filtroRecebidos === f ? 'bg-gray-800 text-white' : 'bg-gray-100 text-gray-500 hover:bg-gray-200'}`}
                      >
                        {f === 'TUDO' ? 'TUDO' : f === 'PRAZO' ? 'A PRAZO' : f}
                      </button>
                    ))}
                  </div>
                </div>
                {recebidos.length === 0 ? (
                  <p className="text-[10px] font-bold text-gray-400 py-4 text-center">Nada recebido no período com esse filtro.</p>
                ) : (
                  <div className="max-h-96 overflow-y-auto mt-1">
                    {recebidos.map((x: any) => (
                      <LinhaPagamento
                        key={x.key || x.id}
                        p={{
                          id: x.id,
                          criadoEm: x.criadoEm,
                          origem: x.metodo === 'BOLETO' ? 'RECEBIMENTO' : x.origem,
                          cliente: x.cliente,
                          vendedor: x.vendedor || vendedorAtual?.nome,
                          metodo: x.metodo,
                          valor: x.valor,
                          detalhe: x.detalhe,
                          reciboNumero: x.reciboNumero,
                        }}
                      />
                    ))}
                  </div>
                )}
              </div>

              {/* A prazo pendente (sobrevive ao fechamento — 167) */}
              {boletosPendentes.length > 0 && (
                <div className="bg-amber-50 rounded-2xl p-4">
                  <p className="text-[10px] font-black text-amber-700 uppercase">A prazo pendente ({boletosPendentes.length}) — {fmt(aprazoPend)}</p>
                  <p className="text-[9px] font-bold text-amber-500 mb-1">Boletos gerados nas vendas a prazo: só saem daqui quando o pagamento ocorrer (baixa automática).</p>
                  <div className="max-h-52 overflow-y-auto">
                    {boletosPendentes.map((b) => (
                      <div key={b.id} className="flex items-center gap-2 py-1.5 border-b border-amber-100/60 last:border-0">
                        <div className="flex-1 min-w-0">
                          <p className="text-[11px] font-bold text-gray-700 truncate">{b.cliente || 'Cliente avulso'}</p>
                          <p className="text-[9px] font-bold text-amber-500">gerado {hora(b.criadoEm)}{b.detalhe ? ` · ${b.detalhe}` : ''}</p>
                        </div>
                        <span className="text-xs font-black text-amber-700">{fmt(b.valor)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Repasses ao vendedor (232 por vendedor) */}
              <div className="bg-white border border-gray-100 rounded-2xl p-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[10px] font-black text-gray-500 uppercase">Pagamentos ao vendedor (repasses com recibo)</p>
                  <button
                    onClick={() => setModalRep(true)}
                    disabled={!repassesSqlOk}
                    className="px-3 py-2 rounded-xl bg-emerald-600 text-white text-[10px] font-black hover:bg-emerald-700 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <i className="fa-solid fa-plus mr-1"></i>PAGAR
                  </button>
                </div>
                {repasses.length === 0 ? (
                  <p className="text-[10px] font-bold text-gray-400 py-3 text-center">Nenhum pagamento ao vendedor registrado ainda.</p>
                ) : (
                  <div className="max-h-64 overflow-y-auto">
                    {repasses.map((r) => (
                      <div key={r.id} className="flex items-center gap-2 py-2 border-b border-gray-50 last:border-0">
                        <div className="flex-1 min-w-0">
                          <p className="text-[11px] font-bold text-gray-700">{fmt(r.valor)} · {r.forma === 'PIX' ? 'Pix' : 'Dinheiro'}</p>
                          <p className="text-[9px] font-bold text-gray-400">{hora(r.criadoEm)}{r.observacao ? ` · ${r.observacao}` : ''}</p>
                        </div>
                        <button
                          onClick={() => abrirReciboRepasse(r)}
                          className="px-2 py-1 rounded-lg bg-gray-100 text-gray-600 text-[9px] font-black hover:bg-gray-200 transition-colors"
                        >
                          <i className="fa-solid fa-receipt mr-1"></i>RECIBO {String(r.reciboNumero || 0).padStart(6, '0')}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Histórico de fechados */}
              {historico.length > 0 && (
                <div className="space-y-2">
                  <p className="text-[10px] font-black text-gray-500 uppercase">Caixas fechados de {vendedorAtual?.nome || 'vendedor'}</p>
                  {historico.map((f) => <CardFechamento key={f.id} f={f} />)}
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* ===================== MODAIS ===================== */}

      {/* FECHAR — pergunta antes (233) */}
      {modalFechar && (
        <ConfirmModal
          title="Fechar o caixa do vendedor?"
          message={`Isso RECEBE o dinheiro à vista de ${vendedorAtual?.nome || 'vendedor'} (${fmt(avistaTotal)} no período), ZERA os contadores e gera o RECIBO DE ENTREGA numerado.\n\nBoletos a prazo pendentes continuam abertos até o pagamento. Deseja realmente fechar?`}
          icon="fa-solid fa-lock"
          type="confirm"
          confirmLabel={fechando ? 'Fechando...' : 'Sim, fechar o caixa'}
          cancelLabel="Cancelar"
          onConfirm={fecharCaixa}
          onCancel={() => { if (!fechando) { setModalFechar(false); setObs(''); } }}
        />
      )}

      {/* EXCLUIR registro aberto (124) */}
      {excluirAlvo && (
        <ConfirmModal
          title="Excluir registro do caixa?"
          message={`Apagar ${fmt(excluirAlvo.valor)} (${excluirAlvo.metodo === 'PIX' ? 'Pix' : excluirAlvo.metodo === 'DEPOSITO' ? 'Depósito' : 'Dinheiro'})${excluirAlvo.cliente ? ` de ${excluirAlvo.cliente}` : ''} do caixa aberto?\n\nA venda, os itens e a comissão NÃO são tocados. Registro já fechado é imutável.`}
          icon="fa-solid fa-trash-can"
          type="danger"
          confirmLabel={excluindo ? 'Excluindo...' : 'Sim, excluir'}
          cancelLabel="Cancelar"
          onConfirm={excluirLancamento}
          onCancel={() => !excluindo && setExcluirAlvo(null)}
        />
      )}

      {/* RECEBI NA RUA — lançamento manual com recibo */}
      {modalLanc && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-3" onClick={() => !lancando && setModalLanc(false)}>
          <div className="bg-white rounded-3xl w-full max-w-md p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-base font-black text-gray-800"><i className="fa-solid fa-hand-holding-dollar text-emerald-600 mr-2"></i>Recebi na rua</h3>
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => setLancTipo('AVISTA')}
                className={`py-2.5 rounded-xl text-[10px] font-black transition-colors ${lancTipo === 'AVISTA' ? 'bg-emerald-600 text-white' : 'bg-gray-100 text-gray-500'}`}
              >
                Venda à vista
              </button>
              <button
                onClick={() => setLancTipo('PRAZO')}
                className={`py-2.5 rounded-xl text-[10px] font-black transition-colors ${lancTipo === 'PRAZO' ? 'bg-amber-500 text-white' : 'bg-gray-100 text-gray-500'}`}
              >
                Parcela a prazo
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {(['DINHEIRO', 'PIX', 'DEPOSITO'] as const).map((m) => (
                <button
                  key={m}
                  onClick={() => setLancMetodo(m)}
                  className={`py-2.5 rounded-xl text-[10px] font-black transition-colors ${lancMetodo === m ? 'bg-gray-800 text-white' : 'bg-gray-100 text-gray-500'}`}
                >
                  {m === 'DINHEIRO' ? 'Dinheiro' : m === 'PIX' ? 'Pix' : 'Depósito'}
                </button>
              ))}
            </div>
            <div className="space-y-1">
              <label className="text-[9px] font-black text-gray-400 uppercase ml-1">Valor recebido R$</label>
              <input
                type="text"
                inputMode="decimal"
                value={lancValor}
                onChange={(e) => setLancValor(e.target.value)}
                placeholder="0,00"
                className="w-full p-4 bg-gray-50 border rounded-2xl font-black text-lg min-w-0"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[9px] font-black text-gray-400 uppercase ml-1">Cliente (opcional)</label>
              <input
                value={lancCliente}
                onChange={(e) => setLancCliente(e.target.value)}
                placeholder="Nome de quem pagou"
                className="w-full p-3 bg-gray-50 border rounded-2xl font-bold text-sm min-w-0"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[9px] font-black text-gray-400 uppercase ml-1">Observação (opcional)</label>
              <input
                value={lancObs}
                onChange={(e) => setLancObs(e.target.value)}
                placeholder={lancTipo === 'PRAZO' ? 'Ex: parcela 2 da venda 1A2B3C' : 'Ex: venda avulsa na feira'}
                className="w-full p-3 bg-gray-50 border rounded-2xl font-bold text-sm min-w-0"
              />
            </div>
            <p className="text-[9px] font-bold text-gray-400 leading-snug">
              Entra no caixa {eVendedor ? 'do seu caixa' : `de ${vendedorAtual?.nome || ''}`} {lancTipo === 'PRAZO' ? 'como VENDA A PRAZO RECEBIDA' : 'à vista'} e trava no próximo fechamento. O recibo individual fica no botão RECIBO da linha.
            </p>
            <div className="flex gap-2 pt-1">
              <button
                onClick={() => setModalLanc(false)}
                disabled={lancando}
                className="flex-1 py-3 rounded-2xl bg-gray-100 text-gray-500 text-xs font-black hover:bg-gray-200 transition-colors"
              >
                Cancelar
              </button>
              <button
                onClick={registrarLancamento}
                disabled={lancando}
                className="flex-1 py-3 rounded-2xl bg-emerald-600 text-white text-xs font-black hover:bg-emerald-700 transition-colors disabled:opacity-50"
              >
                {lancando ? 'Registrando...' : 'Registrar e ver recibo'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* REPASSE — admin paga ao vendedor (232 por vendedor) */}
      {modalRep && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-3" onClick={() => !registrandoRep && setModalRep(false)}>
          <div className="bg-white rounded-3xl w-full max-w-md p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-base font-black text-gray-800"><i className="fa-solid fa-money-bill-transfer text-emerald-600 mr-2"></i>Pagar ao vendedor</h3>
            <p className="text-[10px] font-bold text-gray-400">Pagamento que VOCÊ (admin) faz para {vendedorAtual?.nome || 'vendedor'} — gera RECIBO numerado. Não interfere no fechamento do caixa.</p>
            <div className="grid grid-cols-2 gap-2">
              {(['DINHEIRO', 'PIX'] as const).map((m) => (
                <button
                  key={m}
                  onClick={() => setRepForma(m)}
                  className={`py-2.5 rounded-xl text-[10px] font-black transition-colors ${repForma === m ? 'bg-gray-800 text-white' : 'bg-gray-100 text-gray-500'}`}
                >
                  {m === 'DINHEIRO' ? 'Dinheiro' : 'Pix'}
                </button>
              ))}
            </div>
            <div className="space-y-1">
              <label className="text-[9px] font-black text-gray-400 uppercase ml-1">Valor do pagamento R$</label>
              <input
                type="text"
                inputMode="decimal"
                value={repValor}
                onChange={(e) => setRepValor(e.target.value)}
                placeholder="0,00"
                className="w-full p-4 bg-gray-50 border rounded-2xl font-black text-lg min-w-0"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[9px] font-black text-gray-400 uppercase ml-1">Referência (opcional)</label>
              <input
                value={repObs}
                onChange={(e) => setRepObs(e.target.value)}
                placeholder="Ex: acerto da semana"
                className="w-full p-3 bg-gray-50 border rounded-2xl font-bold text-sm min-w-0"
              />
            </div>
            <div className="flex gap-2 pt-1">
              <button
                onClick={() => setModalRep(false)}
                disabled={registrandoRep}
                className="flex-1 py-3 rounded-2xl bg-gray-100 text-gray-500 text-xs font-black hover:bg-gray-200 transition-colors"
              >
                Cancelar
              </button>
              <button
                onClick={registrarRepasse}
                disabled={registrandoRep}
                className="flex-1 py-3 rounded-2xl bg-emerald-600 text-white text-xs font-black hover:bg-emerald-700 transition-colors disabled:opacity-50"
              >
                {registrandoRep ? 'Registrando...' : 'Registrar + recibo'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default CaixaVendedorView;
