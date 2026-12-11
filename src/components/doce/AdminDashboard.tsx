"use client";
// @ts-nocheck
import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { Product, User, Carga, CargaPendente, Sale, Commission, Client, ReceiveMethod, CommissionPaymentLog, Expense, Category, Subcategory, MelhoriasFlags } from '@/lib/types';
import { ProdutoSalvoResultado } from '@/services/productService';
import type { InsercaoClienteResultado } from '@/services/clientService';
import ConfirmModal from '@/components/doce/ConfirmModal';
import { DIAS_SEMANA } from '@/lib/constants';
import { ehContaAReceber, saldoAberto, preVendaNaFila } from '@/lib/contaAReceber';
import { buscarCnpjReceita, mensagemCnpj, clienteAptoNfe, mascararCnpj, mascararCpf, validaCnpj, validaCpf, CnpjBusca } from '@/lib/cnpjAutocomplete';
// BLOCO 190: frequência de atendimento (semanal/quinzenal/mensal) — motor puro
import { FREQUENCIAS, cicloDe, rotuloSemanaReferencia, type FrequenciaTipo } from '@/lib/frequencia';
// BLOCO 129: CEP automatico (ViaCEP) + cidade/UF/CEP vindos do GPS (Nominatim)
import { mascararCep, buscarCep, cidadeDeEstado, ufDeEstado, cepDeEstado } from '@/lib/endereco';
// BLOCO 71: cliente ESPECIAL GB só existe nas rotas liberadas (Rota 03 Edipo Pena / Rota 04 Gil Pantoja)
import { podeClienteEspecialGB } from '@/lib/regraClienteGB';
// BLOCO 134: fluxo "não pode esquecer de bater a nota" — painel de vendas com nota pendente
// BLOCO 142: prazo SEFAZ de cancelamento (NFC-e 30min / NF-e 24h) — botão some quando vence
import { rotuloDocumentoNota, prazoCancelamentoNota, PrazoCancelamento } from '@/lib/regras-fiscais';
import { notaService } from '@/services/notaService';
import { buscarEanProduto, soDigitosEan, eanCompleto, mensagemEan, EanBusca } from '@/lib/eanAutocomplete';
import Cupom from '@/components/doce/Cupom';
import ClientHistory from '@/components/doce/ClientHistory';
// BLOCO 79: Lucro por Rota — faturamento x custo dos produtos vendidos, rota por rota, ao vivo
import LucroRotas from '@/components/doce/LucroRotas';

// BLOCO 213 (regra do dono: "recrie todos os ícones de todas as telas"): ícones
// PADRONIZADOS de todas as abas/filtros — nenhuma aba só com texto. Font Awesome 6.
const PERIODO_ICON: Record<string, string> = {
  HOJE: 'fa-calendar-day', DIA: 'fa-calendar-day', SEMANA: 'fa-calendar-week', MES: 'fa-calendar', GERAL: 'fa-infinity',
};
const REPORT_ICON: Record<string, string> = {
  RESUMO: 'fa-chart-pie', TOP_PRODUTOS: 'fa-trophy', PRODUTOS_RENTAVEIS: 'fa-coins',
  TOP_CLIENTES: 'fa-users', CATEGORIAS: 'fa-layer-group', VENDEDORES: 'fa-user-tag', DIVIDAS: 'fa-hand-holding-dollar',
};
const CREDIT_ICON: Record<string, string> = {
  TODOS: 'fa-list', COMUM: 'fa-money-bill-wave', CHEQUE: 'fa-money-check', BOLETO: 'fa-barcode',
};
const COMPROVANTE_ICON: Record<string, string> = {
  PENDENTE: 'fa-hourglass-half', CONFIRMADO: 'fa-circle-check', REJEITADO: 'fa-circle-xmark', TODOS: 'fa-list',
};
/** Chip de aba padronizado: ícone + texto (BLOCO 213). */
const IconeAba = ({ icon, children }: { icon: string; children: React.ReactNode }) => (
  <span className="inline-flex items-center gap-1"><i className={`fa-solid ${icon} text-[8px] opacity-70`}></i>{children}</span>
);
// BLOCO 95: Fiscal — fila de produtos vindos das XMLs de compra (Spedy/upload)
import FiscalXml from '@/components/doce/FiscalXml';
// BLOCO 62: validação da chave Pix do recebimento (CPF/CNPJ/telefone/email/EVP)
import { normalizarChavePix, formatPixKey } from '@/lib/pix';
// BLOCO 63: arrastar-e-soltar estilo kanban na ordem do Estoque Central (dnd-kit) —
// substitui as setas de cima/baixo. Mesmo padrão do Bloco 61 (fila de entregas):
// mouse, TOQUE e teclado (espaço pega, setas movem, espaço solta).
import { DndContext, closestCenter, PointerSensor, KeyboardSensor, useSensor, useSensors, MeasuringStrategy, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy, useSortable, sortableKeyboardCoordinates, arrayMove } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { loadLocalState, saveLocalState } from '@/utils/persistence';
import { locationService, notificationService, NOTIFICATION_TYPES, AppNotification, NotificationType } from '@/services/locationService';
import { authHeaders } from '@/services/userService';
import { saleService } from '@/services/saleService';
import AdminEntregas from '@/components/doce/AdminEntregas';
import GestaoCatalogoPortal from '@/components/doce/GestaoCatalogoPortal';
// BLOCO 108: ERP Fiscal & Automações + Kardex + Contas a Receber novo
import ConfiguracoesHub from '@/components/doce/ConfiguracoesHub';
import MovimentacoesEstoque from '@/components/doce/MovimentacoesEstoque';
import AReceberPanel from '@/components/doce/AReceberPanel';
// BLOCO 254: CAIXA UNIFICADO — fim de duas telas (o dono: "tela caixa do David e
// caixa dos vendedores devem ser a mesma tela pq são funções iguais"). SOBRA UMA
// ÚNICA TELA (CaixaVendedorView): filtro de vendedores (David incluso, ele é só
// mais um vendedor), caixa individual por vendedor, FECHAR por período com
// recibo de entrega numerado. REGRA ÚNICA: somente PRONTA ENTREGA, à vista
// recebido na hora, DINHEIRO e PIX (nada de prazo, pré-venda ou depósito).
// A tela antiga do caixa exclusivo do David (CaixaFechamento) saiu do app.
import CaixaVendedorView from '@/components/doce/CaixaVendedorView';
// BLOCO 247: SENHA em TODOS os portais/telas da aba PORTAIS — o Portal do
// Cliente (tela interna) agora pede o mesmo PIN do admin antes de abrir
import PortalSenhaGate from '@/components/doce/PortalSenhaGate';
// BLOCO 219: tela da baixa automática (contas a receber / boletos / Pix — telemetria + sync na mão)
import ConciliacaoView from '@/components/doce/ConciliacaoView';
// BLOCO 221: LOG DE BAIXAS em tela limpa (cada baixa automática na hora que aconteceu)
import LogBaixasView from '@/components/doce/LogBaixasView';
// BLOCO 118: David (R5) não tem comissão — helper da casa
import { isDavidVendedor } from '@/lib/equipe';
// BLOCO 211: ALERTA de vendas sem cobrança — a prazo sem boleto gerado e à vista
// sem recebimento ficam no card da HOME até a cobrança sair (nada passa batido)
import AlertaCobranca from '@/components/doce/AlertaCobranca';

interface AdminDashboardProps {
  products: Product[];
  users: User[];
  cargas: Carga[];
  clients: Client[];
  sales: Sale[];
  commissions: Commission[];
  payoutLogs: CommissionPaymentLog[];
  expenses: Expense[];
  categories: Category[];
  subcategories: Subcategory[];
  addProduct: (n: string, c: number, v: number, com: number, estoque?: number, categoryId?: string, subcategoryId?: string, precoMinimo?: number, fiscal?: Partial<Product>) => Promise<ProdutoSalvoResultado>;
  updateProduct: (id: string, data: Partial<Product>) => Promise<ProdutoSalvoResultado>;
  deleteProduct: (id: string) => void;
  registerStockEntry: (id: string, q: number, c: number) => void;
  adjustStockManual: (id: string, q: number, t: 'ADICAO' | 'SUBTRACAO') => void;
  syncVendedorCarga: (vId: string, itens: { produtoId: string, quantidade: number }[]) => Promise<{ ok: boolean; erro?: string; casaBaixada?: boolean; legado?: boolean }>;
  applyCargaDirectly: (vId: string, itens: { produtoId: string, quantidade: number }[]) => Promise<{ ok: boolean; erro?: string }>;
  // BLOCO 283: pendências aguardando aceite (carga JÁ descontou o central no envio)
  cargasPendentes?: CargaPendente[];
  cancelarCargaPendente?: (id: string) => Promise<{ ok: boolean; erro?: string; mensagem?: string }>;
  // BLOCO 217: props syncVendedorCargaRota2/applyCargaDirectlyRota2 REMOVIDAS
  // junto com a regra de ESTOQUE 1/2 — a carga da van é única (sem modo).
  cargasLoaded: boolean;
  addClient: (data: Omit<Client, 'id'>) => Promise<InsercaoClienteResultado>;
  // BLOCO 181: resultado diz se gravou NOVO ou ATUALIZOU o já existente (sem duplicado)
  updateClient: (id: string, data: Partial<Client>) => void;
  deleteClient: (id: string) => void;
  addUser: (nome: string, foto?: string, telefone?: string, role?: 'ADMIN' | 'VENDEDOR' | 'ENTREGADOR' | 'SECRETARIO') => void;
  updateUser: (id: string, data: Partial<User>) => void;
  deleteUser: (id: string) => Promise<boolean>;
  payCommission: (vId: string, amount: number, type: 'TOTAL' | 'PARCIAL', adminId: string) => void;
  addCategory: (name: string) => void;
  updateCategory: (id: string, updates: Partial<Category>) => void;
  deleteCategory: (id: string) => void;
  addSubcategory: (catId: string, name: string) => void;
  updateSubcategory: (id: string, updates: Partial<Subcategory>) => void;
  deleteSubcategory: (id: string) => void;
  setCommissions: any;
  updateEstoqueCentral: any;
  reinforceCarga: any;
  deleteSale: (id: string) => void;
  /** BLOCO 142: recarrega as vendas do servidor (após cancelar nota) */
  reloadSales?: () => Promise<void>;
  receiveAccount: (saleId: string, method: ReceiveMethod, amount?: number) => void;
  logo: string | null;
  setLogo: (logo: string | null) => void;
  adminUser: User;
  margemGlobalAtiva: boolean;
  setMargemGlobalAtiva: (val: boolean) => void;
  margemGlobalValor: number;
  setMargemGlobalValor: (val: number) => void;
  margemMinima: number;
  setMargemMinima: (val: number) => void;
  margemMinimaAtiva: boolean;
  setMargemMinimaAtiva: (val: boolean) => void;
  pix1Name: string;
  setPix1Name: (val: string) => void;
  pix1Code: string | null;
  setPix1Code: (val: string | null) => void;
  pix2Name: string;
  setPix2Name: (val: string) => void;
  pix2Code: string | null;
  setPix2Code: (val: string | null) => void;
  /** BLOCO 62: chave Pix do recebimento — QR gerado na entrega (CPF/CNPJ/telefone/email/EVP) */
  pixChave: string;
  setPixChave: (val: string) => void;
  adminNotification?: string | null;
  clearAdminNotification?: () => void;
  orderedProductIds: string[]; 
  setOrderedProductIds: (ids: string[]) => void; 
  /** Bloco 23: ordem do PORTAL (catálogo) — independente do PDV */
  portalOrderIds: string[];
  setPortalOrderIds: (ids: string[]) => void;
  companyName: string;
  setCompanyName: (val: string) => void;
  companyCnpj: string;
  setCompanyCnpj: (val: string) => void;
  activateAllProducts?: () => void;
  clientOrder: string[];
  setClientOrder: (ids: string[]) => void;
  /** BLOCO 14: interruptores das melhorias */
  melhorias?: MelhoriasFlags;
  setMelhorias?: (v: MelhoriasFlags) => void;
}

// BLOCO 118: 'CAIXA' era o fechamento exclusivo do David; BLOCO 254: 'CAIXA' SAIU
// do TabType — a única aba de caixa é 'CAIXA_VENDEDOR' (tela unificada).
// BLOCO 156: 'FISCAL_PRODUTOS' = portal /fiscal-produtos — lista editável NCM/CEST/CFOP
type TabType = 'HOME' | 'PORTAIS' | 'CATALOGO' | 'CATALOGO_PORTAL' | 'FISCAL_XML' | 'ENTRADAS' | 'CATEGORIAS' | 'VENDEDORES' | 'CARGAS' | 'CLIENTES' | 'HISTORY' | 'COMISSOES' | 'CAIXA_VENDEDOR' | 'ROTEIRO' | 'REPORTS' | 'CONTAS_RECEBER' | 'COMPROVANTES' | 'ENTREGAS' | 'LUCRO' | 'BACKUP' | 'SETTINGS' | 'CONFIG_ERP' | 'ESTOQUE_MOV' | 'NOTAS_PENDENTES' | 'FISCAL_PRODUTOS' | 'FISCAL_CLIENTES' | 'NOTAS_ESPECIAIS' | 'CONCILIACAO' | 'LOG_BAIXAS';

type ReportType = 'RESUMO' | 'TOP_CLIENTES' | 'TOP_PRODUTOS' | 'CLIENTES_RISCO' | 'VENDAS_CATEGORIAS' | 'PRODUTOS_RENTAVEIS' | null;
type ReportFilterType = 'RESUMO' | 'TOP_PRODUTOS' | 'TOP_CLIENTES' | 'CATEGORIAS' | 'VENDEDORES' | 'DIVIDAS' | 'PRODUTOS_RENTAVEIS';

const AdminDashboard: React.FC<AdminDashboardProps> = (props) => {
  // BLOCO 254 (fix legado): quem estava salvo na aba antiga 'CAIXA' (fechamento
  // exclusivo do David, removida na unificação) cai na aba única 'CAIXA_VENDEDOR'
  // em vez de voltar para a HOME perdidos.
  const [activeTab, setActiveTab] = useState<TabType>(() => {
    const salva = String(loadLocalState('admin_activeTab', 'HOME'));
    return (salva === 'CAIXA' ? 'CAIXA_VENDEDOR' : salva) as TabType;
  });
  const [selectedSale, setSelectedSale] = useState<Sale | null>(() => loadLocalState('admin_selectedSale', null));

  // BLOCO 167 — Configurações organizadas em SUB-ABAS (o dono: "dentro de
  // configurações temos elas todas desorganizadas, arrume isso cada um dentro
  // da sua aba correspondente"). Cada grupo tem sua sub-aba:
  //   GERAL      = dados da empresa + logo/marca + margens de preço
  //   PAGAMENTOS = Pix/QR codes + chave do recebimento
  //   SISTEMA    = melhorias liga/desliga (push, whatsapp, foto...)
  //   INTEGRACOES= atalhos (catálogo do portal, ERP fiscal/automacões, estoque)
  const [settingsTab, setSettingsTab] = useState<'GERAL' | 'PAGAMENTOS' | 'SISTEMA' | 'INTEGRACOES'>('GERAL');

  // ====================================================================
  // BLOCO 145 — PORTAL FISCAL (antes "NOTAS PENDENTES"): as notas de
  // saída que estavam em outros sistemas JÁ FORAM BATIDAS lá — não
  // existe mais lista de pendências no app (nem avisos, nem badge).
  // A aba virou PORTAL FISCAL: só o botão de acesso ao portal (/notas).
  // ====================================================================
  const [viewingClientHistory, setViewingClientHistory] = useState<Client | null>(null);
  const [filterOverdueOnly, setFilterOverdueOnly] = useState(false);
  const [routeFilter, setRouteFilter] = useState<string>('TODOS');
  // BLOCO 12: aba do dia selecionada no Roteiro Semanal (padrao: hoje, Seg-Sab)
  const [roteiroDia, setRoteiroDia] = useState<number>(() => { const d = new Date().getDay(); return d >= 1 && d <= 6 ? d : 1; });
  const [creditTypeFilter, setCreditTypeFilter] = useState<'TODOS' | 'COMUM' | 'CHEQUE' | 'BOLETO'>('TODOS');

  // Comprovantes Pix enviados pelo portal do cliente
  const [comprovantes, setComprovantes] = useState<any[]>([]);
  const [comprovantesLoading, setComprovantesLoading] = useState(true);
  const [comprovantesTick, setComprovantesTick] = useState(0);
  const [comprovantesFilter, setComprovantesFilter] = useState<'PENDENTE' | 'CONFIRMADO' | 'REJEITADO' | 'TODOS'>('PENDENTE');
  const [comprovantesBadge, setComprovantesBadge] = useState(0);
  const [fotoComprovanteModal, setFotoComprovanteModal] = useState<{ id: string; titulo: string } | null>(null);
  const [fotoComprovanteUrl, setFotoComprovanteUrl] = useState<string | null>(null);
  // IDs pendentes ja vistos (para detectar NOVOS comprovantes no polling)
  const seenComprovantesRef = useRef<Set<string> | null>(null);

  // Estado para relatórios individuais
  const [activeReport, setActiveReport] = useState<ReportType>(null);

  useEffect(() => { saveLocalState('admin_activeTab', activeTab); }, [activeTab]);
  useEffect(() => { saveLocalState('admin_selectedSale', selectedSale); }, [selectedSale]);

  const [search, setSearch] = useState('');
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  // BLOCO 63: sensores do arrastar-e-soltar do Estoque Central. Distancia de 8px
  // antes de ativar para NAO roubar o toque do scroll nem o clique dos botoes.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const showToast = (message: string, type: 'success' | 'error' = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3000);
  };

  // ====================================================================
  // BLOCO 247 — NOME REAL DO CLIENTE em todas as telas do admin: o dono viu
  // "(Cliente)" onde deveria estar o nome. Agora o nome resolve SEMPRE:
  // nomeFantasia OU nome do cadastro (o spread do mapClient traz os dois).
  // ====================================================================
  const nomeClienteDe = (id?: string | null): string => {
    const c = (props.clients || []).find((x: any) => x.id === id);
    return String(c?.nomeFantasia || c?.nome || '').trim() || 'Cliente';
  };

  // ====================================================================
  // BLOCO 142 — CANCELAR NOTA (Vendas Realizadas): o card mostra o prazo
  // SEFAZ AO VIVO (NFC-e 30min / NF-e 24h após a autorização) e o botão
  // de cancelar SUMI quando vence — sem precisar recarregar nada. O
  // servidor (/api/notas acao CANCELAR) aplica a MESMA regra (fonte
  // única: regras-fiscais.ts).
  // ====================================================================
  const [agoraFiscal, setAgoraFiscal] = useState(() => new Date());
  useEffect(() => {
    if (activeTab !== 'HISTORY' && activeTab !== 'NOTAS_PENDENTES') return;
    const iv = setInterval(() => setAgoraFiscal(new Date()), 15_000);
    return () => clearInterval(iv);
  }, [activeTab]);

  /** Prazo de cancelamento da nota da venda — null quando não há nota cancelável */
  const prazoCancelSale = (s: Sale): PrazoCancelamento | null => {
    const st = String(s.notaStatus || '').toUpperCase();
    if (st !== 'AUTORIZADA' && st !== 'EMITINDO') return null;
    if (!s.notaRef) return null;
    return prazoCancelamentoNota({ tipo: s.notaTipo, status: s.notaStatus, emitidaEm: s.notaEmitidaEm, fallbackData: s.data, agora: agoraFiscal });
  };

  const [cancelNotaModal, setCancelNotaModal] = useState<{ sale: Sale; prazo: PrazoCancelamento } | null>(null);
  const [cancelNotaJust, setCancelNotaJust] = useState('');
  const [cancelNotaBusy, setCancelNotaBusy] = useState(false);

  const abrirCancelNota = (s: Sale) => {
    const pz = prazoCancelSale(s);
    if (!pz || pz.expirado) { showToast('Prazo SEFAZ de cancelamento vencido.', 'error'); return; }
    setCancelNotaJust('');
    setCancelNotaModal({ sale: s, prazo: pz });
  };

  const confirmarCancelNota = async () => {
    if (!cancelNotaModal) return;
    const just = cancelNotaJust.trim();
    if (just.length < 15) { showToast('Justificativa obrigatória (mínimo 15 caracteres — regra da SEFAZ).', 'error'); return; }
    setCancelNotaBusy(true);
    try {
      const r = await notaService.cancelar(cancelNotaModal.sale.id, just);
      if (!r.ok) { showToast(r.erro || 'Falha ao cancelar na SEFAZ.', 'error'); return; }
      showToast('Nota cancelada na SEFAZ!');
      setCancelNotaModal(null);
      // selectedSale aberto nesta venda? fecha — o badge do card vai atualizar no reload
      setSelectedSale(prev => (prev && prev.id === cancelNotaModal.sale.id ? null : prev));
      await props.reloadSales?.();
    } catch {
      showToast('Falha de conexão ao cancelar.', 'error');
    } finally {
      setCancelNotaBusy(false);
    }
  };

  useEffect(() => {
    if (props.adminNotification) {
      showToast(props.adminNotification);
      props.clearAdminNotification?.();
    }
  }, [props.adminNotification]);

  // ---- Comprovantes do portal ----
  // Refetch = incrementa o tick; os setState acontecem so apos await (sem cascata)
  const loadComprovantes = () => setComprovantesTick(t => t + 1);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // BLOCO 249: o GET inicial serve da cópia do browser dentro do max-age
        // (httpLeve — 0 request = 0 egress = 0 log); todo REFETCH (tick: botão
        // manual, pós-revisar, poll 120s) usa cache:'reload' — tem que chegar
        // fresco, a lista muda quando um vendedor manda comprovante novo.
        const res = await fetch('/api/comprovantes', { headers: authHeaders(), ...(comprovantesTick > 0 ? { cache: 'reload' as const } : {}) });
        const d = await res.json();
        if (cancelled || !res.ok) return;
        const list = d.comprovantes || [];
        setComprovantes(list);
        // Detecta NOVOS comprovantes pendentes (chegados via polling)
        const pendentes = list.filter((c: any) => c.status === 'PENDENTE').map((c: any) => c.id);
        if (seenComprovantesRef.current) {
          const novos = pendentes.filter((id: string) => !seenComprovantesRef.current!.has(id));
          if (novos.length > 0 && activeTab !== 'COMPROVANTES') {
            setComprovantesBadge(b => b + novos.length);
            setToast({ message: `${novos.length} novo(s) comprovante(s) Pix aguardando revisao!`, type: 'success' });
            setTimeout(() => setToast(null), 4000);
          }
        }
        seenComprovantesRef.current = new Set(pendentes);
      } catch {}
      if (!cancelled) setComprovantesLoading(false);
    })();
    return () => { cancelled = true; };
  }, [comprovantesTick, activeTab]);

  // Polling a cada 120s: cobertura quando o push VAPID nao chega
  // (ex.: admin usando o APK WebView — a aba/badge atualiza sozinha).
  // EGRESS: 45s → 120s + pula quando o app esta em background.
  useEffect(() => {
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      setComprovantesTick(t => t + 1);
    }, 120_000);
    return () => clearInterval(id);
  }, []);

  const filteredComprovantes = useMemo(() => {
    if (comprovantesFilter === 'TODOS') return comprovantes;
    return comprovantes.filter(c => c.status === comprovantesFilter);
  }, [comprovantes, comprovantesFilter]);

  const handleRevisarComprovante = async (id: string, acao: 'CONFIRMAR' | 'REJEITAR') => {
    try {
      const res = await fetch('/api/comprovantes/revisar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ id, acao }),
      });
      const d = await res.json();
      if (!res.ok) { showToast(d.error || 'Erro ao revisar comprovante', 'error'); return; }
      showToast(acao === 'CONFIRMAR' ? 'Pagamento confirmado e divida baixada!' : 'Comprovante recusado.');
      loadComprovantes();
    } catch {
      showToast('Erro de conexao ao revisar comprovante', 'error');
    }
  };

  const abrirFotoComprovante = async (id: string, titulo: string) => {
    setFotoComprovanteModal({ id, titulo });
    setFotoComprovanteUrl(null);
    try {
      const res = await fetch(`/api/comprovantes/foto?id=${id}`, { headers: authHeaders() });
      const d = await res.json();
      if (res.ok) setFotoComprovanteUrl(d.foto);
    } catch {}
  };

  const [showProductModal, setShowProductModal] = useState<Product | 'NEW' | null>(null);
  // BLOCO 75 (ESTOQUE TOTAL): entrada deixa de perguntar destino — tudo entra no Estoque Total
  const [showEntryModal, setShowEntryModal] = useState<Product | null>(null);
  const [entryForm, setEntryForm] = useState({ qtd: '', custo: '' });
  const [showClientModal, setShowClientModal] = useState<Client | 'NEW' | null>(null);
  const [showConfirmSync, setShowConfirmSync] = useState(false);
  const [showConfirmApply, setShowConfirmApply] = useState(false);
  const [filtroPeriodo, setFiltroPeriodo] = useState<'HOJE' | 'SEMANA' | 'MES' | 'GERAL'>('HOJE');
  const [showUserModal, setShowUserModal] = useState<User | 'NEW' | null>(null);
  const [expandedDay, setExpandedDay] = useState<number | null>(null);
  const [showReceiveModal, setShowReceiveModal] = useState<Sale | null>(null);
  const [valorRecebidoParcial, setValorRecebidoParcial] = useState<string>('');
  // BLOCO 203 (pedido do dono): clicar em Receber PERGUNTA "Realmente quer
  // receber?" antes de baixar e, ao confirmar, mostra o EMOJI de processando
  // enquanto grava no banco (evita baixa por toque errado).
  const [metodoConfirmar, setMetodoConfirmar] = useState<ReceiveMethod | null>(null);
  const [processandoRecebimento, setProcessandoRecebimento] = useState(false);
  const [payoutVendedor, setPayoutVendedor] = useState<User | null>(null);
  const [payoutType, setPayoutType] = useState<'TOTAL' | 'PARCIAL'>('TOTAL');
  const [partialAmount, setPartialAmount] = useState<string>('');
  // BLOCO 14: detalhes da comissão por vendedor
  const [caixaDetalhe, setCaixaDetalhe] = useState<string | null>(null);
  const [periodoRelatorio, setPeriodoRelatorio] = useState<'HOJE' | 'SEMANA' | 'MES' | 'GERAL'>('MES');
  const [reportFilter, setReportFilter] = useState<ReportFilterType>('RESUMO');
  const [reportPeriodo, setReportPeriodo] = useState<'HOJE' | 'SEMANA' | 'MES' | 'GERAL'>('MES');

  const [backupFormat, setBackupFormat] = useState<'csv' | 'json'>('csv');
  const [confirmAction, setConfirmAction] = useState<{title:string;message:string;icon:string;iconColor?:string;onConfirm:()=>void;type?:string}|null>(null);
  const [confirmDelete, setConfirmDelete] = useState<{ id: string, type: 'PRODUCT' | 'CLIENT' | 'USER' | 'CATEGORY' | 'SUBCATEGORY', name: string } | null>(null);
  const [newCatName, setNewCatName] = useState('');
  const [editingCategory, setEditingCategory] = useState<Category | null>(null);
  
  const [expandedCategorySub, setExpandedCategorySub] = useState<string | null>(null);
  const [newSubName, setNewSubName] = useState('');
  const [editingSub, setEditingSub] = useState<Subcategory | null>(null);

  const [pForm, setPForm] = useState({ codigo: '', nome: '', custo: '', venda: '', comissao: '', comissaoPv: '', margem: '', ativo: true, estoquePrincipal: '', categoryId: '', subcategoryId: '', precoMinimo: '', precoEspecialGb: '', codigoEspecialGb: '', ncm: '', cest: '', cfop: '', ean: '', unidade: 'UN', origem: '0', imagem: '', caixa: '', obs: '' });
  const [clientForm, setClientForm] = useState<Partial<Client>>({ nomeFantasia: '', nome: '', telefone: '', endereco: '', bairro: '', diaRoteiro: 1, ativo: true, ativarCnpj: false, cnpj: '', cpf: '', pinLocalizacao: '', ordem: 0, rota: 'ROTA_01', razaoSocial: '', inscricaoEstadual: '', enderecoNumero: '', enderecoCep: '', enderecoMunicipio: '', enderecoUf: '', email: '', clienteEspecialGb: false, modoCupom: false, frequencia: 'SEMANAL', semanaReferencia: 1 });
  const [cnpjBusca, setCnpjBusca] = useState<{ loading: boolean; msg: string; ok: boolean; endereco?: string }>({ loading: false, msg: '', ok: false });
  // BLOCO 138: dados fiscais do cadastro ficam ATRAS DE UM BOTAO (tela amigavel) —
  // cadastro novo abre FECHADO (so contato); editar abre ABERTO (dados visiveis).
  const [fiscalAberto, setFiscalAberto] = useState(false);
  const cnpjBuscadoRef = useRef('');
  const cepBuscadoRef = useRef(''); // BLOCO 129: CEP já buscado (evita reconsulta a cada tecla)
  const [eanBusca, setEanBusca] = useState<{ loading: boolean; msg: string; ok: boolean; temNcm?: boolean }>({ loading: false, msg: '', ok: false });
  const eanBuscadoRef = useRef('');
  const [userForm, setUserForm] = useState<Partial<User>>({ nome: '', telefone: '', foto: '', pin: '', placaVeiculo: '', rota: 'ROTA_01', rota2: false });
  const [selectedVendedorId, setSelectedVendedorId] = useState('');
  const [stagingCarga, setStagingCarga] = useState<{ [pId: string]: number }>({});
  // BLOCO 217: cargaModo (COM_NF/SEM_NF) REMOVIDO junto com a regra de
  // ESTOQUE 1/ESTOQUE 2 — a carga da van é única, sai do estoque central.

  // ======================================================================
  // BLOCO 215 — CARGA FISCAL: remessa para venda ambulante (NF-e 5949)
  // gerada na carga + devolução AUTOMÁTICA (NF-e de entrada 1949) no retorno.
  // Pedido do dono: "carregamos 50cxs... lá em carga será gerado um documento,
  // por fim quando eu clicar em devolver será feita a devolução tudo
  // automaticamente... o vendedor fica 1 semana fora".
  // ======================================================================
  interface CargaFiscalEstado {
    focus: { configurado: boolean; ambiente: string; ufEmitente: string; emitenteNome: string; emitenteCnpj: string };
    emitenteIncompleto?: string[];
    tabelaOk?: boolean;
    aviso?: string;
    vendedorNome?: string;
    placaVan?: string;
    itensVan?: { produtoId: string; nome: string; quantidade: number; valorUnitario: number; unidade?: string }[];
    unidadesVan?: number;
    remessaAtiva?: { id: string; status: string; nota_numero: string; nota_serie: string; nota_chave: string; nota_protocolo: string; pdf_url: string; erro: string; focus_ref: string; valor_total: number; criado_em: string; placa?: string; peso_kg?: number } | null;
    remessasJornada?: { id: string; status: string; nota_numero: string; focus_ref: string; valor_total: number; criado_em: string; placa?: string; peso_kg?: number; diasDecorridos?: number; diasParaPrazo?: number }[];
    propostaDevolucao?: { produtoId: string; nome: string; valorUnitario: number; carregado: number; vendido: number; devolve: number; porRemessa?: { id: string; ref: string; numero: string; qtd: number; chave: string }[] }[];
    sobrouUnidades?: number;
    devolucoes?: { id: string; status: string; nota_numero: string; erro: string; criado_em: string }[];
    // BLOCO 237 — TOTAL CARREGADO: quanto da van já tem nota e o que é novo.
    coberturaRemessas?: { produtoId: string; nome: string; unidades: number }[];
    unidadesCobertas?: number;
    novoSemNota?: { produtoId: string; nome: string; unidades: number }[];
    unidadesNovoSemNota?: number;
    // BLOCO 245 — prazo de devolução da remessa (14 dias da NF mais antiga).
    prazoDevolucao?: { diasLimite: number; referencia: string; dataLimite: string; diasRestantes: number; vencida: boolean; diasVencida: number } | null;
  }
  const [fiscalCarga, setFiscalCarga] = useState<CargaFiscalEstado | null>(null);
  const [fiscalLoading, setFiscalLoading] = useState(false);
  const [busyFiscal, setBusyFiscal] = useState(false);
  const [showDevolverCarga, setShowDevolverCarga] = useState(false);
  const [devolveEdits, setDevolveEdits] = useState<{ [pid: string]: number }>({});
  const [diasJornada, setDiasJornada] = useState(7);
  // BLOCO 216: peso bruto opcional da carga (kg) — vai na DANFE/porte/manifesto
  const [pesoKgCarga, setPesoKgCarga] = useState('');
  // BLOCO 237: modal que sugere gerar a NF-e de remessa LOGO APÓS aplicar a
  // carga com acréscimo ("clicar em carregar tem que gerar a nf")
  // BLOCO 245: o modal agora lista os ITENS que ficaram SEM NF-e com a carga
  // nova (pedido do dono: "me mostre quando adiciono carga que aquele item
  // ainda nao tem nf") — nome + unidades sem cobertura de remessa viva.
  const [showRemessaAposCarga, setShowRemessaAposCarga] = useState<{ unidades: number; semNota: { nome: string; unidades: number }[] } | null>(null);

  const carregarFiscalCarga = useCallback(async (vId: string) => {
    if (!vId) { setFiscalCarga(null); return; }
    setFiscalLoading(true);
    try {
      const res = await fetch(`/api/cargas-fiscal?vendedorId=${encodeURIComponent(vId)}`, { headers: authHeaders() });
      const j = await res.json();
      if (res.ok && j.ok) setFiscalCarga(j as CargaFiscalEstado);
      else setFiscalCarga(null);
    } catch { setFiscalCarga(null); }
    finally { setFiscalLoading(false); }
  }, []);

  useEffect(() => { void carregarFiscalCarga(selectedVendedorId); }, [selectedVendedorId, carregarFiscalCarga]);

  const gerarRemessaCarga = async () => {
    if (!selectedVendedorId) return;
    setBusyFiscal(true);
    try {
      const res = await fetch('/api/cargas-fiscal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ acao: 'REMESSA', vendedorId: selectedVendedorId, dias: diasJornada, ...(Number(pesoKgCarga) > 0 ? { pesoKg: Number(pesoKgCarga) } : {}) }),
      });
      const j = await res.json();
      if (res.ok && j.ok) {
        if (j.rascunho) showToast('Remessa RASCUNHO gravada — imprima o Documento de Porte (Focus não configurada).', 'success');
        else showToast('REMESSA enviada à SEFAZ! Status: EMITINDO/AUTORIZADA.', 'success');
      } else {
        showToast(j.erro || 'Erro gerando a remessa.', 'error');
      }
      await carregarFiscalCarga(selectedVendedorId);
    } catch (e) {
      showToast('Falha de rede gerando a remessa.', 'error');
    } finally { setBusyFiscal(false); }
  };

  const devolverCargaAutomatico = async () => {
    if (!selectedVendedorId) return;
    setBusyFiscal(true);
    try {
      const itensDevolucao = (fiscalCarga?.propostaDevolucao || []).map(p => ({
        produtoId: p.produtoId,
        devolve: devolveEdits[p.produtoId] ?? p.devolve,
      }));
      const res = await fetch('/api/cargas-fiscal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ acao: 'DEVOLUCAO', vendedorId: selectedVendedorId, itensDevolucao }),
      });
      const j = await res.json();
      if (res.ok && j.ok) {
        if (j.mecanica && j.semRemessa) showToast('Carga devolvida ao estoque (sem remessa — sem documento fiscal).', 'success');
        else if (j.mecanica && j.semItens) showToast('Tudo vendido — estoque devolvido, sem NF-e de devolução.', 'success');
        else if (j.rascunho) showToast(`Devolução RASCUNHO gravada + ${j.mecanicaResumo?.unidades ?? 0} un. devolvidas ao estoque.`, 'success');
        else showToast(`Devolução AUTORIZADA/EMITINDO! ${j.mecanicaResumo?.unidades ?? 0} un. devolvidas ao estoque.`, 'success');
        // BLOCO 245: devolução fora do prazo de 14 dias => aviso forte na cara
        // (devolveu atrasado; a carga nova precisa de NOVA remessa).
        if (j.avisoPrazo) showToast(j.avisoPrazo, 'error');
        setShowDevolverCarga(false);
        setDevolveEdits({});
      } else {
        showToast(j.erro || 'Erro na devolução.', 'error');
      }
      await carregarFiscalCarga(selectedVendedorId);
      if (props.reloadSales) props.reloadSales();
    } catch {
      showToast('Falha de rede na devolução.', 'error');
    } finally { setBusyFiscal(false); }
  };

  /** DOCUMENTO DE PORTE (A4): folha que o vendedor carrega com a carga —
   *  lista dos itens com valores, CFOP/natureza da remessa e instruções
   *  fiscais. Quando a NF-e está autorizada, leva número/chave/protocolo. */
  const imprimirPorteCarga = () => {
    const fc = fiscalCarga;
    if (!fc) return;
    const rem = fc.remessaAtiva;
    const itens = fc.itensVan || [];
    const fmt = (v: number) => (Number(v) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    const total = itens.reduce((a, i) => a + i.quantidade * i.valorUnitario, 0);
    const linhas = itens.map(i =>
      `<tr><td>${String(i.nome || '').replace(/</g, '&lt;')}</td><td style="text-align:center">${i.quantidade}</td><td style="text-align:center">${String(i.unidade || 'UN')}</td><td style="text-align:right">${fmt(i.valorUnitario)}</td><td style="text-align:right">${fmt(i.quantidade * i.valorUnitario)}</td></tr>`
    ).join('');
    const remessaBloco = rem
      ? `<div class="box ok"><b>NF-e REMESSA ${rem.status === 'AUTORIZADA' ? 'AUTORIZADA' : rem.status}</b> — nº ${rem.nota_numero || '—'} série ${rem.nota_serie || '—'}<br>Chave de acesso: ${rem.nota_chave || '—'}<br>Protocolo: ${rem.nota_protocolo || '—'} · Ref: ${rem.focus_ref || '—'}<br><b>Prazo de devolução:</b> até 14 dias da emissão${rem.criado_em ? ` (limite ${new Date(new Date(rem.criado_em).getTime() + 14 * 86400000).toLocaleDateString('pt-BR')})` : ''} — passou? devolva pela NF-e 1949 e gere nova remessa.</div>`
      : `<div class="box warn"><b>REMESSA NÃO EMITIDA</b> — gere a NF-e de Remessa (CFOP 5949) ou emita pelo contador antes de a van circular com mercadoria não vendida.</div>`;
    const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Documento de Porte — Carga ${fc.vendedorNome || ''}</title>
<style>
  * { font-family: Arial, Helvetica, sans-serif; box-sizing: border-box; }
  body { margin: 0; padding: 28px; color: #111; font-size: 13px; }
  h1 { font-size: 18px; margin: 0 0 2px; text-transform: uppercase; letter-spacing: .5px; }
  h2 { font-size: 12px; margin: 0; color: #555; font-weight: bold; }
  .top { display: flex; justify-content: space-between; border-bottom: 2px solid #111; padding-bottom: 10px; margin-bottom: 14px; gap: 20px; }
  .box { border: 1.5px solid #111; border-radius: 8px; padding: 10px 12px; margin: 10px 0; font-size: 12px; line-height: 1.5; }
  .box.ok { border-color: #166534; background: #f0fdf4; }
  .box.warn { border-color: #b45309; background: #fffbeb; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th { background: #f1f1f1; border: 1px solid #999; padding: 6px 8px; text-align: left; font-size: 10px; text-transform: uppercase; }
  td { border: 1px solid #bbb; padding: 6px 8px; }
  .fiscal { font-size: 11px; color: #333; line-height: 1.6; margin-top: 12px; border-top: 1px dashed #888; padding-top: 10px; }
  .assin { display: flex; gap: 40px; margin-top: 36px; }
  .assin div { flex: 1; border-top: 1px solid #111; padding-top: 6px; text-align: center; font-size: 11px; }
  @media print { body { padding: 10mm; } }
</style></head><body>
<div class="top">
  <div>
    <h1>Documento de Porte da Carga</h1>
    <h2>Remessa para venda ambulante — venda a pronta entrega</h2>
    <p style="margin:8px 0 0;font-size:12px"><b>Emitente:</b> ${String(fc.focus.emitenteNome || '—').replace(/</g, '&lt;')} · CNPJ ${fc.focus.emitenteCnpj || '—'}<br>
    <b>Vendedor:</b> ${String(fc.vendedorNome || '—').replace(/</g, '&lt;')} · <b>Jornada:</b> ${diasJornada} dia(s) · <b>Data:</b> ${new Date().toLocaleDateString('pt-BR')}</p>
  </div>
  <div style="text-align:right;font-size:11px;color:#555">
    CFOP <b>5949</b> — Outra saída não especificada<br>Natureza: <b>REMESSA PARA VENDA AMBULANTE</b><br>Pagamento: <b>SEM PAGAMENTO (tPag 90)</b><br>Regime: <b>Simples Nacional</b> — CSOSN 900
  </div>
</div>
${remessaBloco}
<table>
  <thead><tr><th>Produto</th><th style="text-align:center">Qtd</th><th style="text-align:center">Un</th><th style="text-align:right">Valor Unit.</th><th style="text-align:right">Total</th></tr></thead>
  <tbody>${linhas || '<tr><td colspan="5" style="text-align:center">Carga vazia</td></tr>'}</tbody>
  <tfoot><tr><td colspan="4" style="text-align:right"><b>TOTAL (${fc.unidadesVan ?? itens.reduce((a, i) => a + i.quantidade, 0)} un.)</b></td><td style="text-align:right"><b>${fmt(total)}</b></td></tr></tfoot>
</table>
<div class="fiscal">
  <b>INSTRUÇÕES FISCAIS AO VENDEDOR:</b><br>
  1. Carregue SEMPRE esta folha + o DANFE da NF-e de remessa (quando autorizada).<br>
  2. Cada venda do dia = NF-e modelo 55 CFOP 5102 com o CNPJ do cliente (DANFE mini na hora) — a mercadoria vendida viaja com o DANFE DAQUELA venda.<br>
  3. O estoque não vendido retorna com a NF-e de DEVOLUÇÃO (CFOP 1949) referenciando a remessa — gerada automaticamente pelo app no botão DEVOLVER CARGA.<br>
  4. Não circule mercadoria sem documento: parada fiscal pode APREENDER a carga. As notas de compra do fornecedor ficam arquivadas na empresa.<br>
  5. Simples Nacional: recolhimento pelo DAS mensal (PGDAS-D). Produtos com ST: ICMS já recolhido na compra (CSOSN 500).
</div>
<div class="assin"><div>O vendedor (${String(fc.vendedorNome || '').replace(/</g, '&lt;')})</div><div>O responsável pela empresa</div></div>
<script>window.onload = () => { try { window.print(); } catch (e) {} };</script>
</body></html>`;
    const w = window.open('', '_blank');
    if (!w) { showToast('Libere o pop-up para imprimir o documento de porte.', 'error'); return; }
    w.document.write(html);
    w.document.close();
  };

  /** BLOCO 216 — REQUERIMENTO DE REGIME ESPECIAL DE VENDA AMBULANTE + MANIFESTO
   *  DE CARGA (A4, nova aba). SEM ACHISMO: o texto cita só o que é certo no
   *  âmbito NACIONAL (tabela de CFOP — Ajuste SINIEF 17/00; CSOSN — Ajuste
   *  SINIEF 22/08; modelo da NF-e — Ajuste SINIEF 16/13; grupo de pagamento
   *  tPag 90 do schema nacional) e deixa [COMPLETAR] para o RICMS do estado e
   *  nº do processo, que são da competência do contador/SEFAZ estadual. */
  const imprimirRequerimentoAmbulante = () => {
    const fc = fiscalCarga;
    if (!fc) return;
    const remessas = fc.remessasJornada || [];
    const fmt = (v: number) => (Number(v) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    const esc = (s: unknown) => String(s ?? '').replace(/</g, '&lt;');
    const linhasRem = remessas.map(r =>
      `<tr><td>${esc(r.nota_numero || '—')}</td><td>${r.status}</td><td>${(r.criado_em || '').slice(0, 10).split('-').reverse().join('/')}</td><td>${r.diasDecorridos ?? 0}</td><td>${esc(r.placa || fc.placaVan || '—')}</td><td style="text-align:right">${fmt(r.valor_total || 0)}</td></tr>`
    ).join('');
    const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Requerimento — Regime Especial de Venda Ambulante</title>
<style>
  * { font-family: 'Times New Roman', Times, serif; box-sizing: border-box; }
  body { margin: 0; padding: 32px; color: #111; font-size: 14px; line-height: 1.55; }
  h1 { font-size: 16px; text-align: center; margin: 0 0 18px; text-transform: uppercase; letter-spacing: 1px; }
  h2 { font-size: 13px; margin: 18px 0 6px; text-transform: uppercase; }
  p { margin: 6px 0; text-align: justify; }
  .qual { border: 1.5px solid #111; padding: 12px 14px; border-radius: 6px; font-size: 13px; }
  .destaque { background: #fffbeb; border: 1.5px solid #b45309; border-radius: 6px; padding: 10px 12px; font-size: 12px; margin-top: 14px; }
  table { width: 100%; border-collapse: collapse; font-size: 11.5px; margin-top: 6px; }
  th { background: #f1f1f1; border: 1px solid #999; padding: 5px 7px; font-size: 10px; text-transform: uppercase; }
  td { border: 1px solid #bbb; padding: 5px 7px; }
  .assin { display: flex; gap: 60px; margin-top: 44px; }
  .assin div { flex: 1; border-top: 1px solid #111; padding-top: 6px; text-align: center; font-size: 12px; }
  .lugar { margin-top: 22px; font-size: 13px; }
  @media print { body { padding: 12mm; } }
</style></head><body>
<h1>Requerimento — Regime Especial<br>Venda Ambulante / Distribuição com Venda a Pronta Entrega</h1>
<div class="qual">
  <b>Requerente (emitente):</b> ${esc(fc.focus.emitenteNome || '___')} &nbsp;·&nbsp; <b>CNPJ:</b> ${esc(fc.focus.emitenteCnpj || '___')}<br>
  <b>Inscrição Estadual:</b> ___ &nbsp;·&nbsp; <b>Endereço:</b> ___<br>
  <b>CNAE principal:</b> ___ &nbsp;·&nbsp; <b>Regime tributário:</b> Simples Nacional
</div>
<h2>1. Do objeto</h2>
<p>${esc(fc.focus.emitenteNome || 'O requerente')}, empresa atacadista distribuidora de mercadorias, requer à ${'<b>[SEFAZ DO ESTADO — COMPLETAR UF]</b>'} a autorização para operar com <b>remessa de mercadoria para venda ambulante</b>, mediante carga levada por seus vendedores em veículo próprio, com emissão de <b>Nota Fiscal Eletrônica de remessa por carga</b> e <b>venda a pronta entrega no decorrer da jornada</b>, nos procedimentos abaixo.</p>
<h2>2. Da fundamentação (a completar pelo contador)</h2>
<p>O pedido fundamenta-se no <b>[RICMS/${'UF'} — art. ___ / regulamentação estadual da venda ambulante — COMPLETAR]</b> e, no âmbito técnico nacional, na tabela oficial de CFOP (Ajuste SINIEF 17/00 — CFOP 5.949 “outra saída não especificada” e 1.949 “outra entrada não especificada”), na tabela de CSOSN do Simples Nacional (Ajuste SINIEF 22/08) e no Modelo Nacional da NF-e (Ajuste SINIEF 16/13, com o código de pagamento “90 — sem pagamento” do schema nacional).</p>
<h2>3. Dos procedimentos comprometidos</h2>
<p>a) Por cada carga carregada na van, emissão de NF-e (modelo 55) de <b>remessa para venda ambulante — CFOP 5.949</b>, sem pagamento (tPag 90), com identificação do vendedor, veículo (placa) e, quando informado, peso bruto da carga;</p>
<p>b) Cada venda da jornada será documentada por <b>NF-e de venda — CFOP 5.102</b> (DANFE entregue ao cliente na hora), com o estoque remanescente permanecendo sob a propriedade exclusiva do requerente;</p>
<p>c) O remanescente não vendido retornará ao estabelecimento documentado por <b>NF-e de devolução — CFOP 1.949</b>, com <b>referência às NF-e de remessa</b> correspondentes, <b>em até 14 (quatorze) dias contados da emissão da remessa</b>; expirado esse prazo, o remanescente será devolvido imediatamente e nova NF-e de remessa será emitida para a carga que permanecer em circulação;</p>
<p>d) Manutenção de <b>manifesto de carga</b> por vendedor/jornada (abaixo), com as remessas ativas, e do controle de venda/devolução no sistema próprio;</p>
<p>e) Compromisso de observar o <b>prazo de circulação</b> da mercadoria estabelecido na regulamentação estadual [<b>COMPLETAR prazo do RICMS/UF ou do ato concessório</b>] — na ausência de prazo específico, adota-se o compromisso interno de <b>14 (quatorze) dias</b> da emissão da remessa, promovendo a devolução ou a venda dentro dele.</p>
<h2>4. Do manifesto de carga da van — ${esc(fc.vendedorNome || 'vendedor')}</h2>
<table>
  <thead><tr><th>NF-e remessa</th><th>Status</th><th>Emissão</th><th>Dias corridos</th><th>Placa</th><th style="text-align:right">Valor</th></tr></thead>
  <tbody>${linhasRem || '<tr><td colspan="6" style="text-align:center">Nenhuma remessa ativa</td></tr>'}</tbody>
</table>
<p style="font-size:12px;margin-top:8px"><b>Saldo consolidado a devolver:</b> ${fc.sobrouUnidades ?? 0} un. em aberto (${(fc.propostaDevolucao || []).length} produto(s)) · <b>Peso bruto informado:</b> ${esc((remessas.find(r => r.peso_kg) || {} as { peso_kg?: number }).peso_kg ? `${(remessas.find(r => r.peso_kg) as unknown as { peso_kg: number }).peso_kg} kg` : '—')}</p>
<h2>5. Dos veículos utilizados</h2>
<p>Placa(s): <b>${esc(fc.placaVan || '___')}${remessas.filter(r => r.placa && r.placa !== fc.placaVan).length ? ' · ' + esc(remessas.filter(r => r.placa && r.placa !== fc.placaVan).map(r => r.placa).join(', ')) : ''}</b> — veículo próprio, transporte por conta do remetente (sem frete contratado — não incide CT-e).</p>
<div class="destaque"><b>NOTA AO CONTADOR (não vai protocolada):</b> este documento é um MODELO de requerimento — os campos entre colchetes [COMPLETAR] dependem da regulamentação de venda ambulante do RICMS do seu estado e do ato concessório da SEFAZ (nem todos os estados regulam; onde não há, aplica-se o prazo geral de circulação da NF-e). Confirme artigos, prazos e exigências com a fiscalização antes de protocolar.</div>
<p class="lugar">${'___'/*cidade*/}, ____ de ______________ de ____.</p>
<div class="assin"><div>O requerente (responsável legal)</div><div>[Reservado à SEFAZ — protocolo/deferimento]</div></div>
<script>window.onload = () => { try { window.print(); } catch (e) {} };</script>
</body></html>`;
    const w2 = window.open('', '_blank');
    if (!w2) { showToast('Libere o pop-up para o requerimento.', 'error'); return; }
    w2.document.write(html);
    w2.document.close();
  };


  const logoInputRef = useRef<HTMLInputElement>(null);
  const comprovanteFileInputRef = useRef<HTMLInputElement | null>(null);
  const [comprovanteModalSale, setComprovanteModalSale] = useState<Sale | null>(null);
  const [comprovantePreview, setComprovantePreview] = useState<string | null>(null);
  const [comprovanteUploading, setComprovanteUploading] = useState(false);
  const [comprovanteLocal, setComprovanteLocal] = useState<Record<string, string>>({});

  // Foto da ENTREGA (feita pelo entregador no a prazo) — visivel ao admin
  const [fotoEntregaMap, setFotoEntregaMap] = useState<Record<string, boolean>>({});
  const [fotoEntregaView, setFotoEntregaView] = useState<{ sale: Sale; url: string } | null>(null);
  const [fotoEntregaLoading, setFotoEntregaLoading] = useState<string | null>(null);

  const abrirFotoEntrega = async (s: Sale) => {
    setFotoEntregaLoading(s.id);
    try {
      const res = await fetch(`/api/pre-venda/foto?saleId=${s.id}`, { headers: authHeaders() });
      const d = await res.json().catch(() => null);
      if (res.ok && d?.foto) setFotoEntregaView({ sale: s, url: d.foto });
      else showToast(d?.error || 'Sem foto da entrega.', 'error');
    } catch {
      showToast('Nao foi possivel carregar a foto.', 'error');
    } finally {
      setFotoEntregaLoading(null);
    }
  };
  // Helpers para comprovante
  const compressImage = (file: File): Promise<string> => new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const MAX = 1200;
        let w = img.width, h = img.height;
        if (w > MAX || h > MAX) { if (w > h) { h = (h / w) * MAX; w = MAX; } else { w = (w / h) * MAX; h = MAX; } }
        canvas.width = w; canvas.height = h;
        canvas.getContext('2d')!.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.6));
      };
      img.src = e.target?.result as string;
    };
    reader.readAsDataURL(file);
  });

  const shareImage = async (base64: string, fileName: string) => {
    const res = await fetch(base64);
    const blob = await res.blob();
    const file = new File([blob], fileName, { type: 'image/jpeg' });
    if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: 'Comprovante de Venda' });
    } else {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = fileName; a.click();
      URL.revokeObjectURL(url);
    }
  };

  const handleComprovanteCapture = async (saleId: string, file: File) => {
    setComprovanteUploading(true);
    try {
      const base64 = await compressImage(file);
      const { saleService } = await import('@/services/saleService');
      const ok = await saleService.updateSale(saleId, { comprovanteFoto: base64 } as any);
      if (ok) {
        setComprovantePreview(base64);
        setComprovanteLocal(prev => ({ ...prev, [saleId]: base64 }));
        showToast('Foto salva com sucesso!');
      } else {
        showToast('Erro ao salvar foto no banco', 'error');
      }
    } catch (e) {
      console.error('Erro comprovante:', e);
      showToast('Erro ao processar foto', 'error');
    }
    setComprovanteUploading(false);
  };

  const handleComprovanteShare = async (sale: Sale) => {
    // EGRESS: foto sai do banco sob demanda (nao vem mais na lista de vendas)
    const foto = sale.comprovanteFoto || comprovanteLocal[sale.id] || await saleService.getComprovanteFoto(sale.id).catch(() => null);
    if (foto) shareImage(foto, `comprovante_${sale.id}.jpg`);
    else showToast('Nenhum comprovante anexado nesta venda.', 'error');
  };

  const pix1InputRef = useRef<HTMLInputElement>(null);
  const pix2InputRef = useRef<HTMLInputElement>(null);
  const userPhotoInputRef = useRef<HTMLInputElement>(null);

  // ============================================================
  // NOTIFICAÇÕES REALTIME
  // ============================================================
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [showNotifPanel, setShowNotifPanel] = useState(false);
  const [showNotifPrefs, setShowNotifPrefs] = useState(false);
  const [notifPrefs, setNotifPrefs] = useState<NotificationType[]>(() => notificationService.getPreferences());
  const unreadCount = useMemo(() => notifications.filter(n => !n.read).length, [notifications]);

  // Som de notificação
  const playNotifSound = () => {
    try {
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain); gain.connect(ctx.destination);
      osc.frequency.value = 880; osc.type = 'sine';
      gain.gain.value = 0.3;
      osc.start(); osc.stop(ctx.currentTime + 0.15);
      setTimeout(() => {
        const osc2 = ctx.createOscillator();
        const gain2 = ctx.createGain();
        osc2.connect(gain2); gain2.connect(ctx.destination);
        osc2.frequency.value = 1100; osc2.type = 'sine';
        gain2.gain.value = 0.2;
        osc2.start(); osc2.stop(ctx.currentTime + 0.1);
      }, 150);
    } catch (e) {}
  };

  useEffect(() => {
    console.log('[NOTIF] Inscrito no realtime. Tipos ativos:', notifPrefs);
    const cleanup = notificationService.subscribeToRealtime((notif) => {
      // BLOCO 255: NOME DO CLIENTE na cara do aviso (o dono: "poderia aparecer
      // nome do cliente e valor que entrou"). O realtime entrega clientId;
      // o nome vem da lista de clientes já carregada na tela.
      const cid = String((notif.data as Record<string, unknown>)?.clientId || '');
      const cli = cid ? props.clients.find(c => String(c.id) === cid) : null;
      const nomeCli = String(cli?.nomeFantasia || cli?.nome || '').trim();
      const aviso = nomeCli
        ? { ...notif, body: `${nomeCli} — ${notif.body}` }
        : notif;
      console.log('[NOTIF] Notificação recebida:', aviso.title, aviso.body);
      playNotifSound();
      setNotifications(prev => [aviso, ...prev].slice(0, 50));
      // Vibração se disponível
      if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
      // BLOCO 221: a baixa que acabou de virar UPDATE no sales também gerou um
      // aviso persistido no servidor — busca em 5 s para o sino atualizar.
      setTimeout(() => carregarNotifServidorRef.current(), 5000);
    }, notifPrefs);
    return () => {
      console.log('[NOTIF] Cleanup da inscrição realtime');
      cleanup();
    };
  }, [notifPrefs]);

  // ============================================================
  // BLOCO 221 — AVISOS PERSISTIDOS DE BAIXA (servidor)
  // A tabela `notificacoes` guarda o aviso de TODA baixa automatica
  // (webhook Inter em tempo real, cron 07h, auto-sync de 60 min). O polling
  // de 60 s alimenta o sino; o realtime acima continua com o SOM na hora.
  // ============================================================
  const [notifServ, setNotifServ] = useState<AppNotification[]>([]);
  const carregarNotifServidorRef = useRef<() => void>(() => {});
  const carregarNotifServidor = useCallback(async () => {
    try {
      const res = await fetch('/api/notificacoes', { headers: { ...authHeaders() } });
      if (!res.ok) return; // 503 = SQL 221 pendente; 403 = perfil sem avisos
      const d = await res.json().catch(() => null);
      if (!d?.ok) return;
      setNotifServ(((d.itens || []) as Array<Record<string, unknown>>).map(n => ({
        id: String(n.id),
        type: 'BAIXA_BOLETO' as NotificationType,
        title: String(n.titulo || 'Baixa automática'),
        body: String(n.mensagem || ''),
        data: { saleId: n.saleId, origem: n.origem, valor: n.valor },
        createdAt: String(n.criadoEm || new Date().toISOString()),
        read: !!n.lida,
      })));
    } catch { /* silencioso — o realtime cobre o resto */ }
  }, []);
  carregarNotifServidorRef.current = () => { void carregarNotifServidor(); };
  useEffect(() => {
    void carregarNotifServidor();
    // BLOCO 248 (plano free do Supabase no limite): 60s → 180s — o sino com
    // cache leve 60s + max-age no browser (BLOCO 249) no /api/notificacoes continua praticamente em
    // tempo real (realtime + som cobrem o resto) com 1/3 das rodadas.
    const iv = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void carregarNotifServidor();
    }, 180_000);
    return () => clearInterval(iv);
  }, [carregarNotifServidor]);

  /** Não lidas do servidor (persistidas — sobrevivem ao fechar o app). */
  const naoLidasServidor = useMemo(() => notifServ.filter(n => !n.read).length, [notifServ]);
  /** BLOCO 221: badge UNIFICADO — servidor + efêmeras do realtime sem duplicar
   *  (a efêmera de uma baixa que já chegou do servidor não conta duas vezes). */
  const saleIdsServNaoLidas = useMemo(
    () => new Set(notifServ.filter(n => !n.read).map(n => n.data?.saleId).filter(Boolean)),
    [notifServ]
  );
  const naoLidasEfimeras = useMemo(
    () => notifications.filter(n => !n.read && !(n.data?.saleId && saleIdsServNaoLidas.has(n.data.saleId))).length,
    [notifications, saleIdsServNaoLidas]
  );
  const badgeAvisos = naoLidasServidor + naoLidasEfimeras;
  /** Painel: efêmeras do realtime + histórico persistido, mais recente 1º. */
  const notifMerged = useMemo(() => {
    const idsServ = new Set(notifServ.map(n => n.id));
    const efimeras = notifications.filter(n => !idsServ.has(n.id));
    return [...efimeras, ...notifServ]
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 60);
  }, [notifications, notifServ]);

  const toggleNotifPref = (type: NotificationType) => {
    setNotifPrefs(prev => {
      const next = prev.includes(type) ? prev.filter(t => t !== type) : [...prev, type];
      notificationService.savePreferences(next);
      return next;
    });
  };

  const markAllRead = () => {
    setNotifications(prev => prev.map(n => ({ ...n, read: true })));
    // BLOCO 221: marca também no BANCO (POST /api/notificacoes) — o badge das
    // baixas persistentes zera de verdade e sobrevive ao fechar o app.
    fetch('/api/notificacoes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ acao: 'ler_todas' }),
    }).then(() => setNotifServ(prev => prev.map(n => ({ ...n, read: true }))))
      .catch(() => { /* best-effort — SQL 221 pendente nao trava o painel */ });
  };

  // ============================================================
  // LOCALIZAÇÃO DE VENDEDORES
  // ============================================================
  const [locationMap, setLocationMap] = useState<Record<string, { lat: number; lng: number; updated_at: string } | null>>({});
  const [showLocationModal, setShowLocationModal] = useState<{ userId: string; userName: string } | null>(null);
  const [locationLoading, setLocationLoading] = useState<string | null>(null);

  const handleViewLocation = async (userId: string, userName: string) => {
    setLocationLoading(userId);
    const r = await locationService.getLocation(userId);
    if (r.location) {
      setLocationMap(prev => ({ ...prev, [userId]: { lat: r.location!.latitude, lng: r.location!.longitude, updated_at: r.location!.updated_at } }));
      setShowLocationModal({ userId, userName });
    } else {
      setLocationMap(prev => ({ ...prev, [userId]: null }));
      setShowLocationModal({ userId, userName });
      // Mensagem espefica: nunca enviou vs erro real (nada de "offline" generico)
      if (r.status === 401) {
        showToast('Sua sessão de admin expirou. Saia e entre novamente.', 'error');
      } else if (r.status === 0) {
        showToast(`Falha de rede ao consultar: ${r.error || 'sem conexão'}`, 'error');
      } else if (r.status && r.status >= 500) {
        showToast(`Erro do servidor ao consultar GPS: ${r.error || r.status}`, 'error');
      } else {
        showToast('Este vendedor NUNCA enviou localização. No aparelho dele: atualize o app (recarregue), aceite a permissão de GPS e veja se o chip "GPS ok" aparece na tela.', 'error');
      }
    }
    setLocationLoading(null);
  };

  const formatRouteName = (rota: string | undefined) => {
    if (!rota) return "Sem Rota";
    const num = rota.replace('ROTA_', '');
    return `Rota ${num}`;
  };

  const availableRoutes = useMemo(() => {
    const routes = new Set(props.users.filter(u => u.role === 'VENDEDOR').map(u => u.rota).filter(Boolean));
    return Array.from(routes).sort() as string[];
  }, [props.users]);

  const getClientAvgRevenue = (id: string) => {
    const last25Sales = props.sales
      .filter(s => s.clientId === id)
      .sort((a, b) => new Date(b.data).getTime() - new Date(a.data).getTime())
      .slice(0, 25);
    if (last25Sales.length === 0) return "0.00";
    const totalRevenue = last25Sales.reduce((acc, curr) => acc + (curr.valorTotal ?? 0), 0);
    return (totalRevenue / last25Sales.length).toFixed(2);
  };

  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onloadend = () => props.setLogo(reader.result as string);
      reader.readAsDataURL(file);
    }
  };

  const handlePixUpload = (e: React.ChangeEvent<HTMLInputElement>, slot: 1 | 2) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onloadend = () => {
        if (slot === 1) props.setPix1Code(reader.result as string);
        else props.setPix2Code(reader.result as string);
        showToast(`QR Code Pix ${slot} atualizado!`);
      };
      reader.readAsDataURL(file);
    }
  };

  useEffect(() => {
    if (!selectedVendedorId) { setStagingCarga({}); return; }
    // BLOCO 11: so inicializa o rascunho quando os dados de carga REALMENTE
    // chegaram (cargasLoaded). Antes: se o admin selecionava o vendedor antes
    // do fetch terminar, o rascunho nascia VAZIO mas a tela mostrava os valores
    // atuais como fallback (staged ?? atual) — e o "Aplicar/Sincronizar"
    // enviava 0 em tudo que nao foi tocado, ZERANDO a carga do vendedor.
    if (!props.cargasLoaded) return;
    const atual = props.cargas
      .filter(c => c.vendedorId === selectedVendedorId)
      .reduce((acc, curr) => ({ ...acc, [curr.produtoId]: curr.quantidade ?? 0 }), {}); 
    setStagingCarga(atual);
  }, [selectedVendedorId, props.cargasLoaded]);

  const hasCargaChanges = useMemo(() => {
    if (!selectedVendedorId) return false;
    const cargaAtualMap = props.cargas
      .filter(c => c.vendedorId === selectedVendedorId)
      .reduce((acc, curr) => ({ ...acc, [curr.produtoId]: curr.quantidade ?? 0 }), {} as { [id: string]: number }); 
    return props.products.some(p => (cargaAtualMap[p.id] ?? 0) !== (stagingCarga[p.id] ?? 0));
  }, [stagingCarga, props.cargas, selectedVendedorId, props.products]);

  const filterByPeriod = (date: Date, period: string) => {
    const d = new Date(date);
    const today = new Date();
    if (period === 'HOJE') return d.toDateString() === today.toDateString();
    if (period === 'SEMANA') {
      const weekAgo = new Date();
      weekAgo.setDate(today.getDate() - 7);
      return d >= weekAgo;
    }
    if (period === 'MES') return d.getMonth() === new Date().getMonth() && d.getFullYear() === new Date().getFullYear();
    return true;
  };

  const getVendedorStats = (vId: string) => {
    // BLOCO 22: pre-venda ainda na fila NAO e venda — entra no dia da entrega
    const vSales = props.sales.filter(s => s.vendedorId === vId && filterByPeriod(s.data, 'HOJE') && !preVendaNaFila(s));
    const sellerComms = props.commissions.filter(c => c.vendedorId === vId);
    const sellerLogs = props.payoutLogs.filter(l => l.vendedorId === vId);
    const sellerExps = props.expenses.filter(e => e.sellerId === vId);
    // BLOCO 14 — contas simples e certas:
    // Disponivel = comissoes cujo dinheiro JÁ ENTROU, descontando o que já foi
    // pago dentro delas (acerto parcial FIFO). Despesas descontam do valor a pagar.
    const comissaoDisponivel = sellerComms.filter(c => c.status === 'DISPONIVEL').reduce((acc, c) => acc + Math.max(0, (c.valor ?? 0) - (c.valorPago ?? 0)), 0);
    const totalDespesas = sellerExps.reduce((acc, curr) => acc + (curr.valor ?? 0), 0);
    const comissaoAPagar = Math.max(0, comissaoDisponivel - totalDespesas);
    const comissaoAReceber = sellerComms.filter(c => c.status === 'A_RECEBER').reduce((acc, curr) => acc + (curr.valor ?? 0), 0);
    const totalPago = sellerLogs.filter(l => l.aceitado !== false).reduce((acc, l) => acc + (l.valorPago ?? 0), 0);
    // BLOCO 15: liberado pelo admin e ainda SEM o recibo do vendedor
    const liberadoAguardando = sellerLogs.filter(l => l.aceitado === false).reduce((acc, l) => acc + (l.valorPago ?? 0), 0);
    const vendasHoje = vSales.reduce((acc, curr) => acc + (curr.valorTotal ?? 0), 0);
    const comissaoGerada = sellerComms.filter(c => filterByPeriod(c.dataGeracao, 'HOJE')).reduce((acc, curr) => acc + (curr.valor ?? 0), 0);
    return { vendasHoje: Number(vendasHoje.toFixed(2)), comissaoGerada: Number(comissaoGerada.toFixed(2)), comissaoDisponivel: Number(comissaoDisponivel.toFixed(2)), totalDespesas: Number(totalDespesas.toFixed(2)), comissaoAPagar: Number(comissaoAPagar.toFixed(2)), comissaoAReceber: Number(comissaoAReceber.toFixed(2)), totalPago: Number(totalPago.toFixed(2)), liberadoAguardando: Number(liberadoAguardando.toFixed(2)) };
  };

  // ============================================================
  // RELATÓRIOS MEMOIZADOS
  // ============================================================
  const reportStats = useMemo(() => {
    const salesInPeriod = props.sales.filter(s => filterByPeriod(s.data, periodoRelatorio));
    const totalVendas = salesInPeriod.reduce((acc, curr) => acc + (curr.valorTotal ?? 0), 0);
    const paidCommissions = props.payoutLogs.filter(l => filterByPeriod(l.dataPagamento, periodoRelatorio)).reduce((acc, curr) => acc + (curr.valorPago ?? 0), 0);
    const clientMap: { [id: string]: number } = {};
    const prodQtyMap: { [id: string]: number } = {};

    salesInPeriod.forEach(s => { 
      clientMap[s.clientId] = (clientMap[s.clientId] || 0) + (s.valorTotal || 0); 
      s.itens.forEach(i => {
        const qty = i.quantidade || 0;
        prodQtyMap[i.produtoId] = (prodQtyMap[i.produtoId] || 0) + qty;
      });
    });

    const topClients = Object.entries(clientMap).map(([id, total]) => ({ id, nome: props.clients.find(c => c.id === id)?.nomeFantasia || 'Cliente Desconhecido', total: Number(total.toFixed(2)) })).sort((a, b) => b.total - a.total).slice(0, 10);
    const topProducts = Object.entries(prodQtyMap).map(([id, qtd]) => ({ id, nome: props.products.find(p => p.id === id)?.nome || 'Produto Desconhecido', qtd })).sort((a, b) => b.qtd - a.qtd).slice(0, 10);

    const today = new Date();
    const atRisk = props.clients.filter(c => {
      if (!c.ativo) return false;
      const cSales = props.sales.filter(s => s.clientId === c.id);
      if (cSales.length === 0) return false;
      const lastSale = cSales.reduce((latest, s) => {
        const d = new Date(s.data);
        return d > latest ? d : latest;
      }, new Date(0));
      const diffDays = Math.ceil(Math.abs(today.getTime() - lastSale.getTime()) / (1000 * 60 * 60 * 24));
      return diffDays >= 25; 
    }).map(c => {
      const cSales = props.sales.filter(s => s.clientId === c.id);
      const lastSale = cSales.reduce((latest, s) => {
        const d = new Date(s.data);
        return d > latest ? d : latest;
      }, new Date(0));
      const diffDays = Math.ceil(Math.abs(today.getTime() - lastSale.getTime()) / (1000 * 60 * 60 * 24));
      const seller = props.users.find(u => u.id === (cSales[0]?.vendedorId))?.nome || 'N/A';
      return { id: c.id, nome: c.nomeFantasia, dias: diffDays, seller };
    }).sort((a, b) => b.dias - a.dias);

    return { totalVendas: Number(totalVendas.toFixed(2)), totalComissaoPaga: Number(paidCommissions.toFixed(2)), topClients, topProducts, atRisk };
  }, [props.sales, props.payoutLogs, props.clients, props.products, props.users, periodoRelatorio]);

  // NOVO: Relatório de Vendas por Categorias/Subcategorias
  const vendasPorCategoria = useMemo(() => {
    const salesInPeriod = props.sales.filter(s => filterByPeriod(s.data, periodoRelatorio));
    
    const catMap: { [catId: string]: { 
      categoria: string; 
      total: number; 
      qtd: number; 
      subcategorias: { [subId: string]: { subcategoria: string; total: number; qtd: number } } 
    } } = {};

    salesInPeriod.forEach(sale => {
      sale.itens.forEach(item => {
        const product = props.products.find(p => p.id === item.produtoId);
        if (!product) return;

        const catId = product.categoryId || 'SEM_CATEGORIA';
        const catName = catId === 'SEM_CATEGORIA' ? 'Sem Categoria' : (props.categories.find(c => c.id === catId)?.name || 'Desconhecida');
        
        const subId = product.subcategoryId || 'SEM_SUBCATEGORIA';
        const subName = subId === 'SEM_SUBCATEGORIA' ? 'Sem Subcategoria' : (props.subcategories.find(s => s.id === subId)?.name || 'Desconhecida');

        const itemTotal = (item.quantidade || 0) * (item.precoVenda || 0);
        const itemQty = item.quantidade || 0;

        if (!catMap[catId]) {
          catMap[catId] = { categoria: catName, total: 0, qtd: 0, subcategorias: {} };
        }
        catMap[catId].total += itemTotal;
        catMap[catId].qtd += itemQty;

        if (!catMap[catId].subcategorias[subId]) {
          catMap[catId].subcategorias[subId] = { subcategoria: subName, total: 0, qtd: 0 };
        }
        catMap[catId].subcategorias[subId].total += itemTotal;
        catMap[catId].subcategorias[subId].qtd += itemQty;
      });
    });

    return Object.values(catMap)
      .map(cat => ({
        ...cat,
        subcategorias: Object.values(cat.subcategorias)
          .sort((a, b) => b.total - a.total)
      }))
      .sort((a, b) => b.total - a.total);
  }, [props.sales, props.products, props.categories, props.subcategories, periodoRelatorio]);

  // Relatório de Produtos mais Rentáveis (margem x volume) — usa preço REAL de cada venda
  const produtosRentaveis = useMemo(() => {
    const salesInPeriod = props.sales.filter(s => filterByPeriod(s.data, reportPeriodo));
    const productMap = new Map(props.products.map(p => [p.id, p]));
    // Acumula por produto: qtd, receita real, e custo total
    const qtyMap: { [id: string]: number } = {};
    const revenueMap: { [id: string]: number } = {};
    const costMap: { [id: string]: number } = {};
    salesInPeriod.forEach(s => {
      s.itens.forEach(item => {
        const pid = item.produtoId;
        const q = item.quantidade || 0;
        const pv = item.precoVenda || 0;
        qtyMap[pid] = (qtyMap[pid] || 0) + q;
        revenueMap[pid] = (revenueMap[pid] || 0) + (q * pv);
        // Custo = custo cadastrado no produto × qtd vendida
        const prod = productMap.get(pid);
        const custo = prod?.precoCusto || 0;
        costMap[pid] = (costMap[pid] || 0) + (q * custo);
      });
    });

    // Calcula rentabilidade por produto usando preço real de venda
    const rentabilidade = Object.entries(qtyMap).map(([pid, qtd]) => {
      const prod = productMap.get(pid);
      if (!prod) return null;
      const custoUnit = prod.precoCusto || 0;
      const faturamento = revenueMap[pid] || 0;
      const custoTotal = costMap[pid] || 0;
      const lucroTotal = faturamento - custoTotal;
      // Preço médio real de venda = faturamento real / qtd
      const vendaMediaReal = qtd > 0 ? faturamento / qtd : 0;
      const margemUnit = vendaMediaReal - custoUnit;
      const margemPercent = vendaMediaReal > 0 ? ((margemUnit / vendaMediaReal) * 100) : 0;
      return {
        id: pid,
        nome: prod.nome,
        qtd,
        custoUnit: Number(custoUnit.toFixed(2)),
        vendaMediaReal: Number(vendaMediaReal.toFixed(2)),
        margemUnit: Number(margemUnit.toFixed(2)),
        margemPercent: Number(margemPercent.toFixed(1)),
        faturamento: Number(faturamento.toFixed(2)),
        custoTotal: Number(custoTotal.toFixed(2)),
        lucroTotal: Number(lucroTotal.toFixed(2)),
      };
    }).filter(Boolean).sort((a, b) => (b?.lucroTotal || 0) - (a?.lucroTotal || 0));

    // Totais gerais
    const totalFaturamento = rentabilidade.reduce((acc, r) => acc + (r?.faturamento || 0), 0);
    const totalCusto = rentabilidade.reduce((acc, r) => acc + (r?.custoTotal || 0), 0);
    const totalLucro = rentabilidade.reduce((acc, r) => acc + (r?.lucroTotal || 0), 0);
    const totalQtd = rentabilidade.reduce((acc, r) => acc + (r?.qtd || 0), 0);

    return { produtos: rentabilidade, totalFaturamento, totalCusto, totalLucro, totalQtd };
  }, [props.sales, props.products, reportPeriodo]);

  const handleOpenPayout = (v: User) => {
    setPayoutVendedor(v);
    setPayoutType('TOTAL');
    setPartialAmount('');
  };

  const handleConfirmPayout = () => {
    if (!payoutVendedor) return;
    const stats = getVendedorStats(payoutVendedor.id);
    // BLOCO 14: TOTAL = acerta tudo que está a pagar; PARCIAL = valor específico
    const amount = payoutType === 'TOTAL' ? stats.comissaoAPagar : parseFloat(partialAmount);
    if (isNaN(amount) || amount <= 0) { showToast("Valor inválido", "error"); return; }
    if (payoutType === 'PARCIAL' && amount > stats.comissaoAPagar + 0.005) { showToast(`Máximo disponível: R$ ${stats.comissaoAPagar.toFixed(2)}`, "error"); return; }
    props.payCommission(payoutVendedor.id, amount, payoutType, props.adminUser.id);
    setPayoutVendedor(null);
    showToast("Pagamento registrado! O vendedor recebeu o aviso.");
  };

  /** BLOCO 11: monta os itens caindo no valor atual REAL quando o rascunho nao
   * tem o produto — nunca envia 0 silenciosamente (causa do "carga zerada"). */
  const montarItensCarga = (): { produtoId: string, quantidade: number }[] => {
    const cargaAtualMap = props.cargas
      .filter(c => c.vendedorId === selectedVendedorId)
      .reduce((acc, curr) => ({ ...acc, [curr.produtoId]: curr.quantidade ?? 0 }), {} as { [id: string]: number });
    return props.products.map(p => ({ produtoId: p.id, quantidade: stagingCarga[p.id] ?? cargaAtualMap[p.id] ?? 0 }));
  };

  // ===== BLOCO 217 — carga da van SEM modo =====
  // A regra de ESTOQUE 1/2 (temDualEstoque/cargaUsaModo/vanModoSel) foi
  // REMOVIDA: a carga sai do ESTOQUE CENTRAL único e nunca é bloqueada por
  // modo. Aplicar/sync seguem sempre o caminho server-side (/api/cargas).

  const handleSync = async () => {
    if (!selectedVendedorId) return;
    if (!props.cargasLoaded) { showToast('A carga atual ainda está carregando — aguarde 2 segundos e tente de novo.', 'error'); return; }
    const itens = montarItensCarga();
    const r = await props.syncVendedorCarga(selectedVendedorId, itens);
    setShowConfirmSync(false);
    if (r?.ok) {
      // BLOCO 284: o aviso depende do rastro — com colunas do SQL 283 o central
      // JÁ descontou no envio; sem elas (SQL pendente) o desconto é NO ACEITE.
      if (r.legado) showToast('Carga enviada! AVISO: o desconto do estoque central acontece quando o vendedor ACEITAR (rode o SQL 284 para descontar no envio).', 'success');
      else showToast('Carga enviada! O ESTOQUE CENTRAL JÁ DESCONTOU — o vendedor precisa aceitar na aba Minha Carga (ou recusar, e as unidades voltam).', 'success');
    }
    else showToast(r?.erro || 'Erro ao enviar a carga.', 'error');
  };

  const handleApply = async () => {
    if (!selectedVendedorId) return;
    if (!props.cargasLoaded) { showToast('A carga atual ainda está carregando — aguarde 2 segundos e tente de novo.', 'error'); return; }
    const itens = montarItensCarga();
    // BLOCO 237: quantas unidades NOVAS estão entrando na van (delta positivo)
    // — "clicar em carregar tem que gerar a nf com as quantidades anotadas".
    const cargaAtualMap = props.cargas
      .filter(c => c.vendedorId === selectedVendedorId)
      .reduce((acc, curr) => ({ ...acc, [curr.produtoId]: curr.quantidade ?? 0 }), {} as { [id: string]: number });
    const unidadesNovas = itens.reduce((a, i) => a + Math.max(0, i.quantidade - (cargaAtualMap[i.produtoId] ?? 0)), 0);
    // BLOCO 245: quais ITENS ficaram SEM nota com essa carga — quantidade final
    // na van − cobertura das remessas vivas (fiscalCarga é o estado PRÉ-carga;
    // a carga não emite nota, então a cobertura não muda no ato).
    const semNota = itens
      .map(i => {
        const p = props.products.find(pr => pr.id === i.produtoId);
        const coberto = fiscalCarga?.coberturaRemessas?.find(c => c.produtoId === i.produtoId)?.unidades ?? 0;
        return { nome: p?.nome || 'Produto', unidades: Math.max(0, i.quantidade - coberto) };
      })
      .filter(i => i.unidades > 0);
    const r = await props.applyCargaDirectly(selectedVendedorId, itens);
    setShowConfirmApply(false);
    if (r?.ok) {
      showToast('Carga aplicada com sucesso!');
      if (unidadesNovas > 0) setShowRemessaAposCarga({ unidades: unidadesNovas, semNota });
    }
    else showToast(r?.erro || 'Erro ao aplicar a carga.', 'error');
  };

  const handleZeroCarga = () => {
    if (!selectedVendedorId) return;
    setConfirmAction({title: 'Zerar Carga', message: 'Deseja realmente ZERAR toda a carga deste vendedor?', icon: 'fa-solid fa-triangle-exclamation', iconColor: 'text-amber-400', type: 'danger', onConfirm: () => { setConfirmAction(null);
      const zeroed = props.products.reduce((acc, p) => ({ ...acc, [p.id]: 0 }), {});
      setStagingCarga(zeroed);
      showToast("Carga zerada no rascunho. Clique em 'Aplicar Agora' para confirmar.");
    }});
  };

  // BLOCO 63: as setas do Estoque Central viraram kanban — a ordem nova chega
  // pelo onDragEndProduto (arrastar-e-soltar) logo abaixo.

  const moveCategory = (id: string, dir: 'UP' | 'DOWN') => {
    const idx = props.categories.findIndex(c => c.id === id);
    if (idx === -1) return;
    const targetIdx = dir === 'UP' ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= props.categories.length) return;
    
    const current = props.categories[idx];
    const target = props.categories[targetIdx];
    
    props.updateCategory(current.id, { display_order: target.display_order || 0 });
    props.updateCategory(target.id, { display_order: current.display_order || 0 });
    showToast("Ordem atualizada!");
  };

  const moveClient = (id: string, dir: 'UP' | 'DOWN') => {
    const currentOrder = props.clientOrder.length > 0 ? props.clientOrder : props.clients.map(c => c.id);
    const idx = currentOrder.indexOf(id);
    if (idx === -1) return;
    const newOrder = [...currentOrder];
    if (dir === 'UP' && idx > 0) [newOrder[idx], newOrder[idx-1]] = [newOrder[idx-1], newOrder[idx]];
    else if (dir === 'DOWN' && idx < newOrder.length - 1) [newOrder[idx], newOrder[idx+1]] = [newOrder[idx+1], newOrder[idx]];
    props.setClientOrder(newOrder);
    showToast("Ordem do cliente atualizada!");
  };

  const moveClientToDay = (clientId: string, newDay: number) => {
    const client = props.clients.find(c => c.id === clientId);
    if (!client) return;
    props.updateClient(clientId, { diaRoteiro: newDay });
    showToast(`Cliente movido para ${DIAS_SEMANA[newDay]}`);
  };

  const updatePriceFromMargin = (custo: number, margemPercent: number) => {
    const c = Number(custo) || 0;
    const m = Number(margemPercent) || 0;
    return m >= 100 ? c : c / (1 - m / 100);
  };
  const updateMarginFromPrice = (custo: number, venda: number) => {
    const c = Number(custo) || 0;
    const v = Number(venda) || 0;
    return v <= 0 ? 0 : ((v - c) / v) * 100;
  };

  const handleOpenProduct = (p: Product | 'NEW') => {
    const elmaChipsCat = props.categories.find(c => c.name === 'Elma Chips');
    if (p === 'NEW') {
      setPForm({ 
        nome: '', 
        custo: '0.00', 
        venda: props.margemGlobalAtiva ? updatePriceFromMargin(0, props.margemGlobalValor).toFixed(2) : '0.00', 
        comissao: '0.00', 
        margem: props.margemGlobalAtiva ? props.margemGlobalValor.toFixed(2) : '0.00', 
        ativo: true, 
        estoquePrincipal: '0',
        categoryId: elmaChipsCat?.id || '', 
        subcategoryId: '',
        precoMinimo: '0.00',
        precoEspecialGb: '0.00',
        codigoEspecialGb: '',
        precoCupom: '0.00',
        comissaoPv: '',
        codigo: '',
        ncm: '', cest: '', cfop: '5102', ean: '', unidade: 'UN', origem: '0', imagem: '', caixa: '', obs: ''
      });
    } else {
      const precoVenda = Number(p.precoVenda) || 0;
      const precoCusto = Number(p.precoCusto) || 0;
      const margemCalculada = updateMarginFromPrice(precoCusto, precoVenda);
      setPForm({ 
        nome: p.nome ?? '', 
        custo: precoCusto.toFixed(2), 
        venda: precoVenda.toFixed(2), 
        comissao: (p.comissaoPercentual ?? 0).toFixed(2), 
        margem: margemCalculada.toFixed(2), 
        ativo: p.ativo ?? true, 
        estoquePrincipal: (p.estoquePrincipal ?? 0).toString(),
        categoryId: p.categoryId || elmaChipsCat?.id || '', 
        subcategoryId: p.subcategoryId || '',
        precoMinimo: (p.precoMinimo ?? 0).toFixed(2),
        precoEspecialGb: (p.precoEspecialGb ?? 0).toFixed(2),
        codigoEspecialGb: p.codigoEspecialGb || '',
        precoCupom: (p.precoCupom ?? 0).toFixed(2),
        comissaoPv: (p.comissaoPvPercentual === undefined || p.comissaoPvPercentual === null) ? '' : Number(p.comissaoPvPercentual).toFixed(2),
        codigo: p.codigo || '',
        ncm: p.ncm || '', cest: p.cest || '', cfop: p.cfop || '5102', ean: p.ean || '', unidade: p.unidade || 'UN', origem: p.origem || '0', imagem: p.imagem || '', caixa: (p.unidadesPorCaixa === undefined || p.unidadesPorCaixa === null) ? '' : String(p.unidadesPorCaixa), obs: p.obs || ''
      });
    }
    setShowProductModal(p);
  };

  // BLOCO 147: espera o BANCO confirmar — se falhar (ex.: coluna products.codigo
  // ausente, SQL do Bloco 145 não rodado), o dono vê o erro em vez de um
  // "Produto salvo!" mentiroso. O código do produto DEVE persistir.
  const handleSaveProduct = async () => {
    if (!pForm.nome || pForm.custo === '' || pForm.venda === '' || pForm.precoMinimo === '') { showToast("Preencha todos os campos.", 'error'); return; }
    const data: Partial<Product> = { 
      nome: pForm.nome, 
      precoCusto: parseFloat(pForm.custo), 
      precoVenda: parseFloat(pForm.venda), 
      precoMinimo: parseFloat(pForm.precoMinimo),
      // BLOCO 70: preço especial GB — 0 = produto sem preço GB (cai no normal)
      precoEspecialGb: parseFloat(pForm.precoEspecialGb) || 0,
      // BLOCO 108 — MODO CUPOM: preço da NFC anônima (0 = sai no preço de custo)
      precoCupom: parseFloat(pForm.precoCupom) || 0,
      // BLOCO 23 — padrão do dono: comissão vazia = 10% pronta entrega
      comissaoPercentual: pForm.comissao === '' ? 10 : parseFloat(pForm.comissao), 
      ativo: pForm.ativo ?? true, 
      estoquePrincipal: parseInt(pForm.estoquePrincipal) || 0, 
      // BLOCO 217: estoqueNota/estoqueSemnf REMOVIDOS — a regra de ESTOQUE 1/2
      // acabou; o cadastro tem só o ESTOQUE CENTRAL.
      categoryId: pForm.categoryId || undefined, 
      subcategoryId: pForm.subcategoryId || undefined,
      // BLOCO 157 — FIX DO EAN QUE NÃO SAIA: quando o dono APAGA o campo, o
      // form tem que mandar STRING VAZIA (e não undefined). O updateProduct só
      // grava campos definidos — com undefined o EAN antigo ficava salvo pra
      // sempre (e o mesmo valia para codigo/NCM/CEST/CFOP/imagem).
      codigo: (pForm.codigo || '').trim(),
      ncm: (pForm.ncm || '').trim(),
      cest: (pForm.cest || '').trim(),
      cfop: (pForm.cfop || '').trim(),
      ean: (pForm.ean || '').trim(),
      unidade: (pForm.unidade || 'UN').trim() || 'UN',
      origem: (pForm.origem || '0').trim() || '0',
      imagem: (pForm.imagem || '').trim(),
      unidadesPorCaixa: pForm.caixa === '' ? undefined : Math.max(1, parseInt(pForm.caixa) || 1),
      // Bloco 18: obs para o cliente — sempre envia (vazio = limpa no banco)
      obs: (pForm.obs || '').trim(),
      // BLOCO 157: código do produto ESPECIAL GB (vazio = limpa; NF usa o código interno)
      codigoEspecialGb: (pForm.codigoEspecialGb || '').trim(),
    };
    // BLOCO 14 + 23: comissão PV — vazio = padrão do dono (5% gravado no produto)
    data.comissaoPvPercentual = pForm.comissaoPv === '' ? null : parseFloat(pForm.comissaoPv);
    setShowProductModal(null);
    const r = showProductModal === 'NEW'
      ? await props.addProduct(data.nome!, data.precoCusto!, data.precoVenda!, data.comissaoPercentual!, data.estoquePrincipal, data.categoryId, data.subcategoryId, data.precoMinimo, { codigo: data.codigo, ncm: data.ncm, cest: data.cest, cfop: data.cfop, ean: data.ean, unidade: data.unidade, origem: data.origem, comissaoPvPercentual: data.comissaoPvPercentual ?? undefined, imagem: data.imagem, unidadesPorCaixa: data.unidadesPorCaixa, obs: data.obs, precoEspecialGb: data.precoEspecialGb, precoCupom: data.precoCupom, codigoEspecialGb: data.codigoEspecialGb })
      : (typeof showProductModal === 'object' ? await props.updateProduct(showProductModal.id, data) : { ok: false, erro: 'Modal inválido' });
    if (r.ok) {
      showToast("Produto salvo!");
    } else {
      showToast(r.erro || "FALHOU ao salvar no banco! Confira se o SQL mais recente foi rodado no Supabase.", 'error');
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDelete) return;
    if (confirmDelete.type === 'PRODUCT') props.deleteProduct(confirmDelete.id);
    else if (confirmDelete.type === 'CLIENT') { await props.deleteClient(confirmDelete.id); setConfirmDelete(null); return; } // feedback no toast da API (excluido ou desativado)
    else if (confirmDelete.type === 'USER') await props.deleteUser(confirmDelete.id);
    else if (confirmDelete.type === 'CATEGORY') props.deleteCategory(confirmDelete.id);
    else if (confirmDelete.type === 'SUBCATEGORY') props.deleteSubcategory(confirmDelete.id);
    setConfirmDelete(null);
    showToast(`Removido com sucesso`);
  };

  const handleOpenClient = (c: Client | 'NEW') => {
    if (c === 'NEW') setClientForm({ nomeFantasia: '', telefone: '', endereco: '', bairro: '', diaRoteiro: 1, ativo: true, ativarCnpj: false, cnpj: '', cpf: '', pinLocalizacao: '', ordem: 0, rota: availableRoutes[0] || 'ROTA_01', razaoSocial: '', inscricaoEstadual: '', enderecoNumero: '', enderecoCep: '', enderecoMunicipio: '', enderecoUf: '', email: '', clienteEspecialGb: false, modoCupom: false, frequencia: 'SEMANAL', semanaReferencia: 1 });
    else setClientForm({ ...c, rota: c.rota || availableRoutes[0] || 'ROTA_01', cpf: c.cpf || '', frequencia: c.frequencia || 'SEMANAL', semanaReferencia: c.semanaReferencia || 1 });
    setCnpjBusca({ loading: false, msg: '', ok: false });
    cnpjBuscadoRef.current = '';
    // BLOCO 138: NOVO = fiscal fechado (tela amigavel); EDITAR = fiscal aberto (dados ja cadastrados visiveis).
    setFiscalAberto(c !== 'NEW');
    setShowClientModal(c);
  };

  const handlePinLocation = async () => {
    if (navigator.geolocation) {
      showToast("Aguardando GPS...");
      navigator.geolocation.getCurrentPosition(
        async (p) => {
          const lat = p.coords.latitude;
          const lng = p.coords.longitude;
          setClientForm(prev => ({ ...prev, pinLocalizacao: `${lat.toFixed(6)}, ${lng.toFixed(6)}` }));
          try {
            const response = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}`, { headers: { 'Accept-Language': 'pt-BR' } });
            const data = await response.json();
            if (data && data.address) {
              const addr = data.address;
              const fullAddr = `${addr.road || ''}${addr.house_number ? ', ' + addr.house_number : ''}`;
              // BLOCO 129: o GPS agora também preenche CIDADE/UF/CEP/Número
              // (só quando o campo está vazio — nunca sobrescreve o digitado).
              setClientForm(prev => ({
                ...prev,
                endereco: fullAddr || prev.endereco,
                bairro: addr.suburb || addr.neighbourhood || prev.bairro,
                enderecoNumero: String(addr.house_number || '') || prev.enderecoNumero || '',
                enderecoMunicipio: cidadeDeEstado(addr) || prev.enderecoMunicipio || '',
                enderecoUf: ufDeEstado(addr) || prev.enderecoUf || '',
                enderecoCep: cepDeEstado(addr) || prev.enderecoCep || '',
              }));
              showToast("Localização capturada!");
            } else { showToast("Coordenadas capturadas!"); }
          } catch (error) { showToast("GPS capturado, erro no endereço.", "error"); }
        }, 
        (error) => showToast("Erro ao acessar GPS.", "error"),
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
      );
    } else { showToast("GPS não suportado.", "error"); }
  };

  /** Preenche os dados fiscais do formulario com o retorno da Receita (autocomplete CNPJ). */
  const aplicarCnpjNoForm = (d: CnpjBusca) => {
    setClientForm(prev => ({
      ...prev,
      razaoSocial: d.razaoSocial || prev.razaoSocial || '',
      nomeFantasia: prev.nomeFantasia || d.nomeFantasia || '',
      endereco: d.endereco || prev.endereco || '',
      bairro: d.bairro || prev.bairro || '',
      enderecoNumero: d.numero || prev.enderecoNumero || '',
      enderecoCep: d.cep || prev.enderecoCep || '',
      enderecoMunicipio: d.municipio || prev.enderecoMunicipio || '',
      enderecoUf: d.uf || prev.enderecoUf || '',
      telefone: prev.telefone || d.telefone || '',
      // Bloco 12: email so preenche se a Receita tiver e o campo estiver vazio
      email: prev.email || d.email || '',
    }));
  };

  const executarBuscaCnpj = async (digitos: string) => {
    cnpjBuscadoRef.current = digitos;
    setCnpjBusca({ loading: true, msg: '⏳ Buscando CNPJ na Receita Federal...', ok: false, endereco: '' });
    const r = await buscarCnpjReceita(digitos);
    if (!r.ok) { setCnpjBusca({ loading: false, msg: mensagemCnpj(r).msg, ok: false, endereco: '' }); return; }
    aplicarCnpjNoForm(r);
    setCnpjBusca({ loading: false, ...mensagemCnpj(r) });
  };

  /** BLOCO 138 (regra do dono): o cadastro NAO pede mais CPF — so CNPJ.
   *  14 digitos busca a Receita e preenche razao social/endereco/telefone
   *  automaticamente. IE a Receita nao publica (dado de cada SEFAZ estadual). */
  const handleCnpjChange = (raw: string) => {
    const mascarado = mascararCnpj(raw);
    setClientForm(prev => ({ ...prev, cnpj: mascarado }));
    const digitos = mascarado.replace(/\D/g, '');
    if (digitos.length < 14) {
      cnpjBuscadoRef.current = '';
      if (cnpjBusca.msg || cnpjBusca.loading) setCnpjBusca({ loading: false, msg: '', ok: false });
      return;
    }
    if (cnpjBuscadoRef.current === digitos) return;
    void executarBuscaCnpj(digitos);
  };

  /** BLOCO 129: CEP digitado busca o endereço (ViaCEP) e preenche rua/bairro/cidade/UF. */
  const handleCepChange = (raw: string) => {
    const mascarado = mascararCep(raw);
    setClientForm(prev => ({ ...prev, enderecoCep: mascarado }));
    const digitos = mascarado.replace(/\D/g, '');
    if (digitos.length !== 8) return;
    if (cepBuscadoRef.current === digitos) return;
    cepBuscadoRef.current = digitos;
    void (async () => {
      const r = await buscarCep(digitos);
      if (!r.ok) { showToast(`CEP: ${r.erro || 'nao encontrado'}`, 'error'); return; }
      setClientForm(prev => ({
        ...prev,
        endereco: r.logradouro || prev.endereco || '',
        bairro: r.bairro || prev.bairro || '',
        enderecoMunicipio: r.cidade || prev.enderecoMunicipio || '',
        enderecoUf: r.uf || prev.enderecoUf || '',
      }));
      showToast('Endereço preenchido pelo CEP!');
    })();
  };

  /** Preenche o formulario do produto com o retorno da busca do EAN (autocomplete). */
  const aplicarEanNoForm = (r: EanBusca) => {
    setPForm(prev => ({
      ...prev,
      nome: r.nome || prev.nome,
      unidade: r.unidade || prev.unidade,
      // NCM/CEST so vem de fonte brasileira (GoUp/Cosmos); sobrescreve porque o EAN acabou de mudar
      ncm: r.ncm || prev.ncm,
      cest: r.cest || prev.cest,
      // Foto da base (Open Food Facts etc.) — so preenche se o campo ainda estiver vazio
      imagem: (r.imagem && !prev.imagem) ? r.imagem : prev.imagem,
    }));
  };

  const executarBuscaEan = async (digitos: string) => {
    eanBuscadoRef.current = digitos;
    setEanBusca({ loading: true, msg: '⏳ Buscando produto pelo EAN...', ok: false });
    const r = await buscarEanProduto(digitos);
    if (!r.ok) { setEanBusca({ loading: false, msg: mensagemEan(r).msg, ok: false }); return; }
    aplicarEanNoForm(r);
    setEanBusca({ loading: false, ...mensagemEan(r) });
  };

  /** Limpa o EAN e dispara a busca automatica ao completar um GTIN valido (8/12/13/14 digitos). */
  const handleEanChange = (raw: string) => {
    const digitos = soDigitosEan(raw);
    setPForm(prev => ({ ...prev, ean: digitos }));
    if (!eanCompleto(digitos)) {
      eanBuscadoRef.current = '';
      if (eanBusca.msg || eanBusca.loading) setEanBusca({ loading: false, msg: '', ok: false });
      return;
    }
    if (eanBuscadoRef.current === digitos) return;
    void executarBuscaEan(digitos);
  };

  const handleSaveClient = async () => {
    if (!clientForm.nomeFantasia || !clientForm.telefone) { showToast("Preencha Nome e Telefone.", 'error'); return; }
    // BLOCO 202 (correção do dono — "erro ao editar clientes!"): o CEP NÃO
    // bloqueia mais o salvamento do cadastro. 155 dos 325 clientes estão sem
    // CEP e a validação antiga (BLOCO 153) impedia editar qualquer um deles —
    // virava o toast de erro em TODA edição. A regra real (J3) é outra:
    // CEP obrigatório fica na GERAÇÃO DO BOLETO (BoletoCard recusa e pede o
    // CEP na hora). Aqui no cadastro: salva normal e AVISA para completar
    // depois (o filtro "sem CEP" do portal de clientes fiscais ajuda).
    const cepDigitos = (clientForm.enderecoCep || '').replace(/\D/g, '');
    const cepIncompleto = cepDigitos.length > 0 && cepDigitos.length !== 8;
    if (cepIncompleto) { showToast("CEP incompleto — complete os 8 dígitos ou apague o campo (vazio = preencher depois).", 'error'); return; }
    const cnpjDigitos = (clientForm.cnpj || '').replace(/\D/g, '');
    if (cnpjDigitos.length > 0 && cnpjDigitos.length < 14) { showToast("CNPJ incompleto — complete os 14 dígitos ou apague o campo.", 'error'); return; }
    if (cnpjDigitos.length > 0 && !validaCnpj(cnpjDigitos)) { showToast("CNPJ inválido (dígitos verificadores não conferem).", 'error'); return; }
    // BLOCO 189: CPF do pagador do boleto — quando preenchido, tem que ser válido
    const cpfDigitos = (clientForm.cpf || '').replace(/\D/g, '');
    if (cpfDigitos.length > 0 && cpfDigitos.length !== 11) { showToast("CPF incompleto — complete os 11 dígitos ou apague o campo.", 'error'); return; }
    if (cpfDigitos.length > 0 && !validaCpf(cpfDigitos)) { showToast("CPF inválido (dígitos verificadores não conferem).", 'error'); return; }
    const payload: Omit<Client, 'id'> = { nomeFantasia: clientForm.nomeFantasia!, telefone: clientForm.telefone!, endereco: clientForm.endereco || '', bairro: clientForm.bairro || '', diaRoteiro: clientForm.diaRoteiro ?? 1, ativo: clientForm.ativo ?? true, ativarCnpj: clientForm.ativarCnpj ?? false, cnpj: clientForm.cnpj, cpf: clientForm.cpf, pinLocalizacao: clientForm.pinLocalizacao, ordem: clientForm.ordem ?? 0, nome: clientForm.nome, observacoes: clientForm.observacoes, rota: clientForm.rota || availableRoutes[0] || 'ROTA_01', razaoSocial: clientForm.razaoSocial, inscricaoEstadual: clientForm.inscricaoEstadual, enderecoNumero: clientForm.enderecoNumero, enderecoCep: clientForm.enderecoCep, enderecoMunicipio: clientForm.enderecoMunicipio, enderecoUf: clientForm.enderecoUf, email: clientForm.email, clienteEspecialGb: podeClienteEspecialGB(clientForm.rota || availableRoutes[0] || 'ROTA_01') ? (clientForm.clienteEspecialGb ?? false) : false, modoCupom: clientForm.modoCupom ?? false, frequencia: clientForm.frequencia || 'SEMANAL', semanaReferencia: clientForm.semanaReferencia || 1 };
    // BLOCO 202: aviso AMIGÁVEL quando salva sem CEP (não é erro — o cadastro
    // vai direto; o CEP só é cobrado na hora de gerar o boleto do Inter).
    const semCep = cepDigitos.length === 0;
    const avisoSemCep = ' Cliente salvo SEM CEP — complete quando for gerar boleto.';
    // BLOCO 181: espera o banco responder e DIZ a verdade — gravou novo ou
    // mesclou no cadastro JÁ EXISTENTE (o guardião do insertClient nunca cria
    // a segunda linha com o mesmo CNPJ/nome).
    if (showClientModal === 'NEW') {
      const r = await props.addClient(payload);
      if (!r?.ok) { showToast('Não gravou no banco — verifique a conexão e tente de novo.', 'error'); return; }
      showToast(r.mesclado ? `Cliente JÁ EXISTIA (${r.nomeExistente}) — cadastro EXISTENTE atualizado, sem criar duplicado ✓${semCep ? avisoSemCep : ''}` : `Cliente salvo!${semCep ? avisoSemCep : ''}`);
    }
    else if (typeof showClientModal === 'object') {
      const ok = await props.updateClient(showClientModal.id, payload);
      if (!ok) { showToast('Não gravou no banco — verifique a conexão e tente de novo.', 'error'); return; }
      showToast(`Cliente atualizado!${semCep ? avisoSemCep : ''}`);
    }
    setShowClientModal(null);
  };

  const handleOpenUserModal = (u: User | 'NEW') => {
    if (u === 'NEW') setUserForm({ nome: '', telefone: '', foto: '', pin: '123456', placaVeiculo: '', rota: 'AUTO', role: 'VENDEDOR', rota2: false });
    else setUserForm({ nome: u.nome ?? '', telefone: u.telefone ?? '', foto: u.foto ?? '', pin: u.pin ?? '', placaVeiculo: u.placaVeiculo ?? '', rota: u.rota || 'ROTA_01', role: u.role, ativo: u.ativo, rota2: u.rota2 === true }); 
    setShowUserModal(u);
  };

  const handleUserPhotoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onloadend = () => setUserForm(prev => ({ ...prev, foto: reader.result as string }));
      reader.readAsDataURL(file);
    }
  };

  const handleSaveUser = () => {
    if (!userForm.nome) return;
    if (showUserModal === 'NEW') props.addUser(userForm.nome, userForm.foto, userForm.telefone, (userForm.role as any) || 'VENDEDOR');
    else if (typeof showUserModal === 'object') props.updateUser(showUserModal.id, userForm);
    setShowUserModal(null);
    showToast("Usuário salvo!");
  };

  // BLOCO 99 (regra do dono): LIGA/DESLIGA o usuário NA HORA — desligado, o
  // card dele na tela inicial (login) aparece travado como DESLIGADO e o PIN
  // para de funcionar (a API /api/login ja bloqueia usuario inativo). O admin
  // nao pode desligar a si mesmo.
  const handleToggleUserAtivo = (u: User) => {
    if (u.ativo !== false && props.adminUser && u.id === props.adminUser.id) {
      showToast('Você não pode desligar o seu próprio acesso.', 'error');
      return;
    }
    const ligando = u.ativo === false;
    props.updateUser(u.id, { ativo: ligando });
    showToast(ligando
      ? `${u.nome} LIGADO — card ativo na tela inicial.`
      : `${u.nome} DESLIGADO — card travado na tela inicial e PIN bloqueado.`);
  };

  const handleAddCategory = () => {
    if (!newCatName) return;
    props.addCategory(newCatName);
    setNewCatName('');
    showToast("Categoria adicionada!");
  };

  const handleUpdateCategoryName = () => {
    if (!editingCategory || !newCatName) return;
    props.updateCategory(editingCategory.id, { name: newCatName });
    setEditingCategory(null);
    setNewCatName('');
    showToast("Categoria atualizada!");
  };
  
  const handleAddSubcategory = (catId: string) => {
    if (!newSubName) return;
    props.addSubcategory(catId, newSubName);
    setNewSubName('');
    showToast("Subcategoria adicionada!");
  };

  const handleUpdateSubName = () => {
    if (!editingSub || !newSubName) return;
    props.updateSubcategory(editingSub.id, { name: newSubName });
    setEditingSub(null);
    setNewSubName('');
    showToast("Subcategoria atualizada!");
  };

  // BLOCO 203 (pedido do dono): os botões de método SÓ marcam o método
  // escolhido; a baixa só acontece depois da pergunta "Realmente quer
  // receber?". Ao confirmar, mostra o emoji de processando e AGUARDA o
  // banco gravar antes de fechar o modal.
  const pedirConfirmacaoRecebimento = (method: ReceiveMethod) => {
    if (processandoRecebimento) return;
    const valor = parseFloat(valorRecebidoParcial);
    if (Number.isNaN(valor) || valor <= 0) { showToast('Informe um valor válido.', 'error'); return; }
    setMetodoConfirmar(method);
  };

  const handleConfirmReceive = async () => {
    if (!showReceiveModal || !metodoConfirmar || processandoRecebimento) return;
    const valor = parseFloat(valorRecebidoParcial);
    setProcessandoRecebimento(true);
    try {
      await props.receiveAccount(showReceiveModal.id, metodoConfirmar, valor);
      setShowReceiveModal(null);
      setMetodoConfirmar(null);
      showToast('Recebimento registrado!');
    } finally {
      setProcessandoRecebimento(false);
    }
  };

  const updateStaging = (pId: string, delta: number) => {
    const p = props.products.find(prod => prod.id === pId);
    if (!p) return;
    const noV = props.cargas.find(c => c.vendedorId === selectedVendedorId && c.produtoId === pId)?.quantidade ?? 0; 
    // BLOCO 75 (ESTOQUE TOTAL): casa unica — a carga sai do Estoque Total
    const casaDisp = p.estoquePrincipal ?? 0;
    const totalDisp = casaDisp + noV; 
    const novaQ = Math.max(0, Math.min(totalDisp, (stagingCarga[pId] ?? noV) + delta));
    setStagingCarga(prev => ({ ...prev, [pId]: novaQ }));
  };

  const handleStagingInputChange = (pId: string, value: string) => {
    const p = props.products.find(prod => prod.id === pId);
    if (!p) return;
    const noV = props.cargas.find(c => c.vendedorId === selectedVendedorId && c.produtoId === pId)?.quantidade ?? 0;
    // BLOCO 75 (ESTOQUE TOTAL): casa unica
    const casaDisp = p.estoquePrincipal ?? 0;
    const totalDisp = casaDisp + noV;
    let novaQ = parseInt(value) || 0;
    if (novaQ < 0) novaQ = 0;
    if (novaQ > totalDisp) novaQ = totalDisp;
    setStagingCarga(prev => ({ ...prev, [pId]: novaQ }));
  };

  const contasAReceber = useMemo(() => {
    // BLOCO 22: conta a receber = venda ENTREGUE (ou pronta-entrega) com saldo
    // em aberto — nao depende do metodo gravado. Pre-venda na fila nao entra
    // (ainda nao foi entregue); venda paga nao entra (saldo zero). Pega tambem
    // o restante de pagamento parcial que antes sumia do filtro antigo.
    let filtered = props.sales.filter(ehContaAReceber);
    if (filterOverdueOnly) {
      const today = new Date(); today.setHours(0,0,0,0);
      filtered = filtered.filter(s => {
        if (!s.dataVencimento) return false;
        const dueDate = new Date(s.dataVencimento);
        dueDate.setHours(0,0,0,0);
        return dueDate <= today;
      });
    }

    if (creditTypeFilter !== 'TODOS') {
      filtered = filtered.filter(s => {
        const desc = s.detalhePagamento?.toUpperCase() || '';
        if (creditTypeFilter === 'CHEQUE') return desc.includes('CHEQUE');
        if (creditTypeFilter === 'BOLETO') return desc.includes('BOLETO');
        if (creditTypeFilter === 'COMUM') return desc.includes('COMUM') || (!desc.includes('CHEQUE') && !desc.includes('BOLETO'));
        return true;
      });
    }

    if (search && activeTab === 'CONTAS_RECEBER') {
      filtered = filtered.filter(s => {
        const client = props.clients.find(c => c.id === s.clientId);
        return client?.nomeFantasia.toLowerCase().includes(search.toLowerCase());
      });
    }

    return filtered;
  }, [props.sales, filterOverdueOnly, creditTypeFilter, search, activeTab, props.clients]);

  // Busca em lote quais vendas a prazo em aberto tem foto da entrega (entregador)
  useEffect(() => {
    if (activeTab !== 'CONTAS_RECEBER') return;
    const ids = contasAReceber.map(s => s.id);
    if (ids.length === 0) return;
    let alive = true;
    (async () => {
      try {
        const res = await fetch(`/api/pre-venda/foto?saleIds=${encodeURIComponent(ids.join(','))}`, { headers: authHeaders() });
        if (!res.ok) return;
        const d = await res.json().catch(() => null);
        if (alive && d?.temFoto) setFotoEntregaMap(prev => ({ ...prev, ...d.temFoto }));
      } catch { /* silencioso */ }
    })();
    return () => { alive = false; };
  }, [activeTab, contasAReceber]);

  const MenuCard = ({ icon, title, tab, color, badge }: any) => (
    <button onClick={() => { setActiveTab(tab); if (tab === 'COMPROVANTES') setComprovantesBadge(0); }} className="bg-white p-6 rounded-3xl shadow-sm border border-gray-100 flex flex-col items-center justify-center gap-3 active:scale-95 transition-all text-center group">
      <div className={`relative w-14 h-14 ${color} rounded-2xl flex items-center justify-center text-xl shadow-inner group-hover:scale-110 transition-transform`}>
        <i className={`fa-solid ${icon}`}></i>
        {!!badge && badge > 0 && <span className="absolute -top-1.5 -right-1.5 min-w-[22px] h-[22px] px-1 bg-rose-500 text-white text-[10px] font-black rounded-full flex items-center justify-center shadow-lg border-2 border-white animate-pulse">{badge > 9 ? '9+' : badge}</span>}
      </div>
      <span className="text-[11px] font-black uppercase text-gray-700 tracking-tight">{title}</span>
    </button>
  );

  const filteredProducts = useMemo(() => {
    return props.products.filter(p => (p.nome ?? '').toLowerCase().includes(search.toLowerCase()));
  }, [props.products, search]);

  // BLOCO 63: fim do arrasto no Estoque Central — soltou, o produto encaixa na
  // ordem certa (mesma ordem que o PDV usa). Se a busca esta filtrando a lista,
  // a ordem nova dos visiveis e reaplicada na lista COMPLETA (os fora do filtro
  // nao saem do lugar).
  const onDragEndProduto = (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const visiveis = filteredProducts.map(p => p.id);
    const from = visiveis.indexOf(String(active.id));
    const to = visiveis.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    const movidos = arrayMove(visiveis, from, to);
    let k = 0;
    const nova = props.products.map(p => (movidos.indexOf(p.id) >= 0 ? movidos[k++] : p.id));
    props.setOrderedProductIds(nova);
    showToast('Ordem atualizada!');
  };

  // BLOCO 63: card de produto ordenavel (kanban). O handle de arrasto e o grip
  // a esquerda (no lugar das antigas setas) — o resto do card continua clicavel
  // (abre o editor) e os botoes de entrada/edicao continuam funcionando.
  const SortableProduto = ({ p }: { p: Product }) => {
    const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: p.id });
    return (
      <div ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={`relative ${isDragging ? 'z-50' : ''}`}>
        <div className={`bg-white p-3 sm:p-4 rounded-3xl border shadow-sm flex items-center gap-2.5 min-w-0 transition-all hover:border-blue-200 ${!p.ativo ? 'opacity-50 grayscale' : ''}`}>
          <div
            ref={setActivatorNodeRef}
            {...attributes}
            {...listeners}
            title="Arraste para mudar a ordem no PDV"
            className={`w-7 self-stretch min-h-[52px] bg-gray-50 text-gray-400 rounded-lg flex items-center justify-center border border-gray-100 flex-shrink-0 cursor-grab active:cursor-grabbing touch-none select-none ${isDragging ? 'opacity-60' : ''}`}>
            <i className="fa-solid fa-grip-vertical"></i>
          </div>
          <div className="flex-1 min-w-0 cursor-pointer" onClick={() => handleOpenProduct(p)}>
            <h3 className="font-bold text-gray-800 text-[13px] leading-tight uppercase break-words">{p.nome}</h3>
            <div className="flex items-center gap-1.5 mt-1 flex-wrap min-w-0">
              {/* BLOCO 217: o card mostra só o ESTOQUE CENTRAL — os contadores
                  NF/cupom (estoque 1/2) foram removidos junto com a regra */}
              <span className="text-[10px] font-black text-blue-600 bg-blue-50 px-1.5 py-0.5 rounded-lg border border-blue-100 tracking-tighter whitespace-nowrap" title="Estoque Central"><i className="fa-solid fa-boxes-stacked mr-1 text-[8px]"></i>{p.estoquePrincipal} un</span>
              <span className="text-[10px] font-black text-emerald-600 bg-emerald-50 px-1.5 py-0.5 rounded-lg border border-emerald-100 tracking-tighter whitespace-nowrap">R$ {p.precoVenda.toFixed(2)}</span>
            </div>
          </div>
          <div className="flex gap-1.5 flex-shrink-0">
            <button onClick={() => setShowEntryModal(p)} className="bg-emerald-50 text-emerald-600 w-10 h-10 rounded-xl border border-emerald-100 flex items-center justify-center active:scale-90 shadow-sm"><i className="fa-solid fa-plus-circle text-lg"></i></button>
            <button onClick={() => handleOpenProduct(p)} className="bg-blue-50 text-blue-600 w-10 h-10 rounded-xl border border-blue-100 flex items-center justify-center active:scale-90 shadow-sm"><i className="fa-solid fa-pencil-alt text-sm"></i></button>
          </div>
        </div>
      </div>
    );
  };

  const filteredHistory = useMemo(() => {
    // BLOCO 22: "Vendas Realizadas" nao mostra pre-venda ainda na fila/rota —
    // ela CAI EM VENDAS NO DIA DA ENTREGA (data_venda vira a data da entrega,
    // regra do Bloco 14). Antes o pedido aparecia no dia do registro como
    // "EM ABERTO" e depois some daquele dia quando entregue — parecia venda
    // perdida. FALHOU continua visivel (tentativa real, pode estar paga).
    return props.sales.filter(s => !preVendaNaFila(s) && filterByPeriod(s.data, filtroPeriodo)).sort((a, b) => (b.data?.getTime() ?? 0) - (a.data?.getTime() ?? 0));
  }, [props.sales, filtroPeriodo]);

  const historySummary = useMemo(() => filteredHistory.reduce((acc, sale) => {
    acc.total += (sale.valorTotal ?? 0); 
    // BLOCO 22: cartoes verdadeiros — Dinheiro/Pix pelo metodo REAL gravado
    // (receiveAccount grava o metodo ao receber); "A Prazo" virou "A Receber"
    // = saldo em aberto de venda ja entregue (venda paga NAO aparece mais
    // como a prazo).
    if (sale.metodoPagamento === 'DINHEIRO') acc.dinheiro += (sale.valorTotal ?? 0);
    if (sale.metodoPagamento === 'PIX') acc.pix += (sale.valorTotal ?? 0);
    if (ehContaAReceber(sale)) acc.prazo += saldoAberto(sale);
    return acc;
  }, { total: 0, dinheiro: 0, pix: 0, prazo: 0 }), [filteredHistory]);

  const filteredClients = useMemo(() => {
    let clients = props.clients.filter(c => {
      const matchesSearch = c.nomeFantasia.toLowerCase().includes(search.toLowerCase());
      const matchesRoute = routeFilter === 'TODOS' || c.rota === routeFilter;
      return matchesSearch && matchesRoute;
    });
    
    if (props.clientOrder.length > 0) {
      const orderMap = new Map(props.clientOrder.map((id, idx) => [id, idx]));
      clients.sort((a, b) => {
        const idxA = orderMap.get(a.id) ?? 999999;
        const idxB = orderMap.get(b.id) ?? 999999;
        return idxA - idxB;
      });
    } else {
      clients.sort((a, b) => (a.ordem || 0) - (b.ordem || 0));
    }
    
    return clients;
  }, [props.clients, search, routeFilter, props.clientOrder]);

  // Helper para renderizar cards de relatório
  const REPORT_COLOR_MAP: Record<string, { active: string; icon: string; inactive: string; chevron: string }> = {
    blue:    { active: 'border-blue-500 bg-blue-50 shadow-lg',   icon: 'bg-blue-600 text-white',   inactive: 'bg-blue-100 text-blue-600',   chevron: 'bg-blue-600 text-white' },
    emerald: { active: 'border-emerald-500 bg-emerald-50 shadow-lg', icon: 'bg-emerald-600 text-white', inactive: 'bg-emerald-100 text-emerald-600', chevron: 'bg-emerald-600 text-white' },
    purple:  { active: 'border-purple-500 bg-purple-50 shadow-lg',  icon: 'bg-purple-600 text-white',   inactive: 'bg-purple-100 text-purple-600',  chevron: 'bg-purple-600 text-white' },
    amber:   { active: 'border-amber-500 bg-amber-50 shadow-lg',   icon: 'bg-amber-600 text-white',   inactive: 'bg-amber-100 text-amber-600',   chevron: 'bg-amber-600 text-white' },
    rose:    { active: 'border-rose-500 bg-rose-50 shadow-lg',     icon: 'bg-rose-600 text-white',    inactive: 'bg-rose-100 text-rose-600',    chevron: 'bg-rose-600 text-white' },
    indigo:  { active: 'border-indigo-500 bg-indigo-50 shadow-lg', icon: 'bg-indigo-600 text-white',  inactive: 'bg-indigo-100 text-indigo-600',  chevron: 'bg-indigo-600 text-white' },
    cyan:    { active: 'border-cyan-500 bg-cyan-50 shadow-lg',     icon: 'bg-cyan-600 text-white',    inactive: 'bg-cyan-100 text-cyan-600',    chevron: 'bg-cyan-600 text-white' },
    orange:  { active: 'border-orange-500 bg-orange-50 shadow-lg', icon: 'bg-orange-600 text-white',  inactive: 'bg-orange-100 text-orange-600', chevron: 'bg-orange-600 text-white' },
    teal:    { active: 'border-teal-500 bg-teal-50 shadow-lg',     icon: 'bg-teal-600 text-white',    inactive: 'bg-teal-100 text-teal-600',    chevron: 'bg-teal-600 text-white' },
    red:     { active: 'border-red-500 bg-red-50 shadow-lg',      icon: 'bg-red-600 text-white',     inactive: 'bg-red-100 text-red-600',     chevron: 'bg-red-600 text-white' },
    green:   { active: 'border-green-500 bg-green-50 shadow-lg',   icon: 'bg-green-600 text-white',   inactive: 'bg-green-100 text-green-600',   chevron: 'bg-green-600 text-white' },
    gray:    { active: 'border-gray-500 bg-gray-50 shadow-lg',    icon: 'bg-gray-600 text-white',    inactive: 'bg-gray-100 text-gray-600',    chevron: 'bg-gray-600 text-white' },
  };

  const ReportCard = ({ icon, title, color, reportType, description }: { icon: string; title: string; color: string; reportType: ReportType; description: string }) => {
    const isActive = activeReport === reportType;
    const colorClasses = REPORT_COLOR_MAP[color] || REPORT_COLOR_MAP.blue;
    return (
      <button 
        onClick={() => setActiveReport(isActive ? null : reportType)}
        className={`w-full p-5 rounded-2xl border-2 transition-all text-left ${
          isActive 
            ? colorClasses.active
            : 'border-gray-100 hover:border-gray-200 hover:bg-gray-50'
        }`}
      >
        <div className="flex items-start gap-4">
          <div className={`w-12 h-12 rounded-xl flex items-center justify-center ${isActive ? colorClasses.icon : colorClasses.inactive}`}>
            <i className={`fa-solid ${icon} ${isActive ? 'text-xl' : 'text-lg'}`}></i>
          </div>
          <div className="flex-1">
            <h4 className={`font-black text-gray-800 ${isActive ? 'text-lg' : 'text-base'}`}>{title}</h4>
            <p className={`text-gray-500 text-sm mt-1 ${isActive ? 'font-medium' : ''}`}>{description}</p>
          </div>
          <div className={`w-8 h-8 rounded-full flex items-center justify-center transition-transform ${isActive ? `${colorClasses.chevron} rotate-180` : 'bg-gray-100 text-gray-400'}`}>
            <i className="fa-solid fa-chevron-down text-xs"></i>
          </div>
        </div>
      </button>
    );
  };

  // Render do conteúdo do relatório ativo
  const renderActiveReport = () => {
    switch (activeReport) {
      case 'RESUMO':
        return (
          <div className="space-y-6 animate-in fade-in duration-300">
            <div className="grid grid-cols-2 gap-4">
              <div className="bg-white p-4 rounded-3xl shadow-sm border border-gray-100 flex flex-col items-center text-center min-w-0">
                <p className="text-[9px] font-black uppercase text-gray-400 mb-1">Faturamento no Período</p>
                <h2 className="text-lg sm:text-2xl font-black text-blue-600 tabular-nums break-words">R$ {reportStats.totalVendas.toFixed(2)}</h2>
                <p className="text-[10px] text-gray-400 mt-1">Período: {periodoRelatorio}</p>
              </div>
              <div className="bg-white p-4 rounded-3xl shadow-sm border border-gray-100 flex flex-col items-center text-center min-w-0">
                <p className="text-[9px] font-black uppercase text-gray-400 mb-1">Comissões Pagas</p>
                <h2 className="text-lg sm:text-2xl font-black text-emerald-600 tabular-nums break-words">R$ {reportStats.totalComissaoPaga.toFixed(2)}</h2>
                <p className="text-[10px] text-gray-400 mt-1">Período: {periodoRelatorio}</p>
              </div>
            </div>
            
            <div className="bg-white p-6 rounded-3xl shadow-sm border border-gray-100">
              <h3 className="font-black text-gray-800 uppercase text-xs tracking-wider mb-4 flex items-center gap-2">
                <i className="fa-solid fa-boxes-stacked text-blue-600"></i> Produtos Mais Vendidos
              </h3>
              <div className="divide-y divide-gray-50">
                {reportStats.topProducts.map((p, i) => (
                  <div key={p.id} className="py-3 flex justify-between items-center">
                    <div className="flex items-center gap-3">
                      <span className="text-xs font-black text-gray-300">#{i+1}</span>
                      <span className="text-xs font-bold text-gray-700 uppercase break-words">{p.nome}</span>
                    </div>
                    <span className="text-xs font-black text-blue-600 bg-blue-50 px-2 py-1 rounded-lg">{p.qtd} un</span>
                  </div>
                ))}
                {reportStats.topProducts.length === 0 && <p className="text-center py-4 text-gray-400 text-sm">Nenhum produto vendido no período</p>}
              </div>
            </div>
          </div>
        );

      case 'TOP_CLIENTES':
        return (
          <div className="space-y-4 animate-in fade-in duration-300">
            <div className="bg-white p-6 rounded-3xl shadow-sm border border-gray-100">
              <h3 className="font-black text-gray-800 uppercase text-xs tracking-wider mb-4 flex items-center gap-2">
                <i className="fa-solid fa-star text-yellow-500"></i> Top 10 Clientes (Volume R$)
              </h3>
              <div className="divide-y divide-gray-50">
                {reportStats.topClients.map((c, i) => (
                  <div key={c.id} className="py-3 flex justify-between items-center">
                    <div className="flex items-center gap-3">
                      <span className="text-xs font-black text-gray-300">#{i+1}</span>
                      <span className="text-xs font-bold text-gray-700 uppercase break-words">{c.nome}</span>
                    </div>
                    <span className="text-xs font-black text-gray-900">R$ {c.total.toFixed(2)}</span>
                  </div>
                ))}
                {reportStats.topClients.length === 0 && <p className="text-center py-4 text-gray-400 text-sm">Nenhum cliente no período</p>}
              </div>
            </div>
          </div>
        );

      case 'CLIENTES_RISCO':
        return (
          <div className="space-y-4 animate-in fade-in duration-300">
            <div className="bg-rose-600 p-6 rounded-[2.5rem] shadow-xl text-white">
              <h3 className="font-black uppercase text-xs tracking-widest mb-4 flex items-center gap-2">
                <i className="fa-solid fa-triangle-exclamation text-yellow-400"></i> Clientes em Risco (Ausentes 25d+)
              </h3>
              <div className="space-y-3">
                {reportStats.atRisk.map((c, i) => (
                  <div key={c.id} className="flex justify-between items-center bg-white/10 p-4 rounded-2xl border border-white/10 backdrop-blur-sm">
                    <div className="flex-1 pr-3">
                      <p className="text-[11px] font-black uppercase leading-tight">{c.nome}</p>
                      <p className="text-[9px] font-bold opacity-60 mt-1 uppercase">Vendedor: {c.seller}</p>
                    </div>
                    <div className="text-right">
                      <p className="text-sm font-black text-yellow-400">{c.dias} dias</p>
                      <p className="text-[8px] font-bold opacity-40 uppercase">Sem compra</p>
                    </div>
                  </div>
                ))}
                {reportStats.atRisk.length === 0 && (
                  <p className="text-center py-4 text-[10px] font-black opacity-40 uppercase">Nenhum cliente em alerta no momento.</p>
                )}
              </div>
            </div>
          </div>
        );

      case 'VENDAS_CATEGORIAS':
        return (
          <div className="space-y-4 animate-in fade-in duration-300">
            <div className="bg-white p-6 rounded-3xl shadow-sm border border-gray-100">
              <h3 className="font-black text-gray-800 uppercase text-xs tracking-wider mb-4 flex items-center gap-2">
                <i className="fa-solid fa-layer-group text-indigo-600"></i> Vendas por Categorias e Subcategorias
              </h3>
              <p className="text-[10px] text-gray-400 mb-4">Período: {periodoRelatorio}</p>
              
              {vendasPorCategoria.length === 0 ? (
                <p className="text-center py-8 text-gray-400 text-sm">Nenhuma venda no período selecionado</p>
              ) : (
                <div className="space-y-4">
                  {vendasPorCategoria.map((cat, catIndex) => (
                    <div key={cat.categoria} className="border border-gray-100 rounded-2xl overflow-hidden">
                      {/* Header da Categoria */}
                      <div className="bg-indigo-50 px-4 py-3 flex justify-between items-center border-b border-gray-100">
                        <div className="flex items-center gap-3">
                          <span className="w-6 h-6 bg-indigo-600 text-white rounded-full flex items-center justify-center text-xs font-black">{catIndex + 1}</span>
                          <span className="font-black text-indigo-700 uppercase text-sm">{cat.categoria}</span>
                        </div>
                        <div className="text-right">
                          <p className="text-sm font-black text-indigo-700">R$ {cat.total.toFixed(2)}</p>
                          <p className="text-[9px] font-bold text-indigo-400 uppercase">{cat.qtd} un</p>
                        </div>
                      </div>
                      
                      {/* Subcategorias */}
                      <div className="p-2 space-y-2">
                        {Object.entries(cat.subcategorias).map(([subId, sub]) => (
                          <div key={subId} className="bg-white p-3 rounded-xl border border-gray-50 flex justify-between items-center">
                            <div className="flex items-center gap-2">
                              <i className="fa-solid fa-circle text-[6px] text-gray-300"></i>
                              <span className="text-xs font-semibold text-gray-600 uppercase">{sub.subcategoria}</span>
                            </div>
                            <div className="text-right">
                              <p className="text-xs font-black text-gray-800">R$ {sub.total.toFixed(2)}</p>
                              <p className="text-[8px] font-bold text-gray-400 uppercase">{sub.qtd} un</p>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        );

      case 'PRODUTOS_RENTAVEIS':
        return (
          <div className="space-y-5 animate-in fade-in duration-300">
            {/* KPIs de resumo */}
            <div className="grid grid-cols-2 gap-3">
              <div className="bg-emerald-600 p-4 rounded-3xl shadow-lg text-white min-w-0">
                <p className="text-[9px] font-black uppercase opacity-60 mb-1">Lucro Total</p>
                <h2 className="text-base sm:text-xl font-black tabular-nums break-words">R$ {produtosRentaveis.totalLucro.toFixed(2)}</h2>
                <p className="text-[9px] font-bold opacity-50 mt-1">Receita - Custo</p>
              </div>
              <div className="bg-white p-4 rounded-3xl shadow-sm border border-gray-100 min-w-0">
                <p className="text-[9px] font-black uppercase text-gray-400 mb-1">Margem Geral</p>
                <h2 className="text-xl font-black text-emerald-600">{produtosRentaveis.totalFaturamento > 0 ? ((produtosRentaveis.totalLucro / produtosRentaveis.totalFaturamento) * 100).toFixed(1) : '0.0'}%</h2>
                <p className="text-[9px] font-bold text-gray-400 mt-1">Lucro / Faturamento</p>
              </div>
              <div className="bg-white p-4 rounded-3xl shadow-sm border border-gray-100 min-w-0">
                <p className="text-[9px] font-black uppercase text-gray-400 mb-1">Faturamento</p>
                <h2 className="text-base sm:text-xl font-black text-blue-600 tabular-nums break-words">R$ {produtosRentaveis.totalFaturamento.toFixed(2)}</h2>
                <p className="text-[9px] font-bold text-gray-400 mt-1">{produtosRentaveis.totalQtd} un vendidas</p>
              </div>
              <div className="bg-white p-4 rounded-3xl shadow-sm border border-gray-100 min-w-0">
                <p className="text-[9px] font-black uppercase text-gray-400 mb-1">Custo Total</p>
                <h2 className="text-base sm:text-xl font-black text-rose-500 tabular-nums break-words">R$ {produtosRentaveis.totalCusto.toFixed(2)}</h2>
                <p className="text-[9px] font-bold text-gray-400 mt-1">Investimento no período</p>
              </div>
            </div>

            {/* Lista de produtos */}
            <div className="bg-white rounded-3xl shadow-sm border border-gray-100 overflow-hidden">
              <div className="bg-emerald-50 px-5 py-4 border-b border-emerald-100">
                <h3 className="font-black text-emerald-800 uppercase text-xs tracking-wider flex items-center gap-2">
                  <i className="fa-solid fa-trophy text-emerald-600"></i> Ranking de Rentabilidade
                </h3>
                <p className="text-[10px] text-emerald-600/70 font-semibold mt-1">Ordenado por lucro total (margem unitária x unidades vendidas)</p>
              </div>

              {produtosRentaveis.produtos.length === 0 ? (
                <p className="text-center py-10 text-gray-400 text-sm">Nenhum produto vendido no período</p>
              ) : (
                <div className="divide-y divide-gray-50">
                  {produtosRentaveis.produtos.map((p, i) => {
                    const maxLucro = produtosRentaveis.produtos[0]?.lucroTotal || 1;
                    const barWidth = Math.max(8, ((p?.lucroTotal || 0) / maxLucro) * 100);
                    const rankColor = i === 0 ? 'text-yellow-500' : i === 1 ? 'text-gray-400' : i === 2 ? 'text-amber-700' : 'text-gray-300';
                    return (
                      <div key={p?.id} className="px-5 py-4">
                        {/* Header do produto */}
                        <div className="flex items-center justify-between mb-2">
                          <div className="flex items-center gap-3 min-w-0">
                            <span className={`text-sm font-black ${rankColor} w-6 text-center`}>#{i + 1}</span>
                            <span className="text-xs font-bold text-gray-800 uppercase break-words">{p?.nome}</span>
                          </div>
                          <span className="text-sm font-black text-emerald-600 whitespace-nowrap ml-3">R$ {p?.lucroTotal.toFixed(2)}</span>
                        </div>
                        {/* Barra de progresso visual */}
                        <div className="w-full h-2 bg-gray-100 rounded-full mb-3 overflow-hidden">
                          <div className="h-full bg-gradient-to-r from-emerald-400 to-emerald-600 rounded-full transition-all" style={{ width: `${barWidth}%` }}></div>
                        </div>
                        {/* Métricas detalhadas */}
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          <div className="bg-gray-50 rounded-xl px-2.5 py-2 text-center">
                            <p className="text-[8px] font-black uppercase text-gray-400">Custo Un.</p>
                            <p className="text-[11px] font-black text-gray-700">R$ {p?.custoUnit}</p>
                          </div>
                          <div className="bg-gray-50 rounded-xl px-2.5 py-2 text-center">
                            <p className="text-[8px] font-black uppercase text-gray-400">Venda Média</p>
                            <p className="text-[11px] font-black text-blue-600">R$ {p?.vendaMediaReal}</p>
                          </div>
                          <div className="bg-gray-50 rounded-xl px-2.5 py-2 text-center">
                            <p className="text-[8px] font-black uppercase text-gray-400">Margem</p>
                            <p className="text-[11px] font-black text-emerald-600">{p?.margemPercent}%</p>
                          </div>
                          <div className="bg-gray-50 rounded-xl px-2.5 py-2 text-center">
                            <p className="text-[8px] font-black uppercase text-gray-400">Unid.</p>
                            <p className="text-[11px] font-black text-gray-700">{p?.qtd}</p>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        );

      default:
        return null;
    }
  };

  return (
    <div className="space-y-6 pb-10">
      {toast && (
        <div className="fixed top-20 left-4 right-4 z-[300] flex justify-center animate-in slide-in-from-top duration-300 pointer-events-none">
          <div className={`${toast.type === 'success' ? 'bg-emerald-600' : 'bg-rose-600'} text-white px-6 py-3 rounded-2xl shadow-2xl font-black text-xs uppercase flex items-center gap-3`}>
            <i className={`fa-solid ${toast.type === 'success' ? 'fa-circle-check' : 'fa-circle-exclamation'}`}></i>{toast.message}
          </div>
        </div>
      )}

      {activeTab !== 'HOME' && (
        <div className="flex items-center gap-2 mb-2">
          <button onClick={() => { setActiveTab('HOME'); setSearch(''); setActiveReport(null); }} className="w-10 h-10 bg-white text-blue-600 rounded-xl flex items-center justify-center shadow-sm border border-gray-100 active:scale-90 transition-transform"><i className="fa-solid fa-arrow-left"></i></button>
          {/* BLOCO 221: SINO GLOBAL — o aviso de baixa aparece em TODAS as abas,
              não só na HOME (o dono: "toda baixa a gente seja comunicado"). */}
          <div className="flex-1" />
          <button onClick={() => { setShowNotifPanel(!showNotifPanel); if (showNotifPanel) markAllRead(); }} className="relative w-10 h-10 bg-white text-blue-600 rounded-xl flex items-center justify-center shadow-sm border border-gray-100 active:scale-90"><i className="fa-solid fa-bell text-sm"></i>{badgeAvisos > 0 && (<span className="absolute -top-1 -right-1 w-5 h-5 bg-rose-500 text-white text-[8px] font-black rounded-full flex items-center justify-center animate-pulse">{badgeAvisos > 9 ? '9+' : badgeAvisos}</span>)}</button>
        </div>
      )}

      {activeTab === 'HOME' && (
        <div className="space-y-6 py-4">
          <div className="px-2 flex items-center justify-between"><div><h2 className="text-2xl font-black text-gray-800 tracking-tight">Painel Administrativo</h2><p className="text-xs text-gray-400 font-semibold uppercase tracking-wider">Gestão e Controle Total</p></div><div className="flex items-center gap-2"><button onClick={() => setShowNotifPrefs(true)} className="w-10 h-10 bg-white text-gray-400 rounded-xl flex items-center justify-center shadow-sm border border-gray-100 active:scale-90"><i className="fa-solid fa-sliders text-xs"></i></button><button onClick={() => { setShowNotifPanel(!showNotifPanel); if (showNotifPanel) markAllRead(); }} className="w-10 h-10 bg-white text-blue-600 rounded-xl flex items-center justify-center shadow-sm border border-gray-100 active:scale-90 relative"><i className="fa-solid fa-bell text-sm"></i>{badgeAvisos > 0 && (<span className="absolute -top-1 -right-1 w-5 h-5 bg-rose-500 text-white text-[8px] font-black rounded-full flex items-center justify-center animate-pulse">{badgeAvisos > 9 ? '9+' : badgeAvisos}</span>)}</button></div></div>
          {/* ================================================================
              BLOCO 211 (pedido do dono): NADA DE VENDA PASSA SEM COBRAR —
              card no topo da HOME: venda A PRAZO sem boleto gerado
              (esqueceram de gerar) e venda À VISTA sem recebimento. “Abrir
              venda” abre o cupom — no card do boleto ficam GERAR BOLETO e o
              CANCELAR BOLETO (Bloco 210, trocar data que o cliente pediu).
              BLOCO 214 (pedido do dono): “Retire o card de vendas sem
              cobrança e deixe apenas para o admin” — EXCLUSIVO DO ADMIN:
              saiu da HOME do vendedor e a API só responde para ADMIN.
              ================================================================ */}
          <AlertaCobranca
            onAbrirVenda={(saleId) => {
              const s = props.sales.find(x => x.id === saleId);
              if (s) setSelectedSale(s);
              else showToast('Venda não está no cache — abra pelo Histórico de Vendas.', 'error');
            }}
          />
          <div className="grid grid-cols-2 gap-4">
            {/* BLOCO 191 (regra do dono): aba PORTAIS — todos os portais num lugar só */}
            <MenuCard icon="fa-sitemap" title="Portais" tab="PORTAIS" color="bg-violet-50 text-violet-600" />
            {/* BLOCO 196 (regra do dono): os ÍCONES DOS PORTAIS saíram da HOME —
                Portal Fiscal, Portal de Entradas, Produtos Fiscais, Clientes
                Fiscais, Notas Especiais e Catálogo do Portal ficam APENAS dentro
                da aba PORTAIS (nenhum atalho duplicado na home). */}
            <MenuCard icon="fa-boxes-stacked" title="Estoque" tab="CATALOGO" color="bg-blue-50 text-blue-600" />
            <MenuCard icon="fa-tags" title="Categorias" tab="CATEGORIAS" color="bg-indigo-50 text-indigo-600" />
            <MenuCard icon="fa-truck-ramp-box" title="Cargas" tab="CARGAS" color="bg-orange-50 text-orange-600" />
            <MenuCard icon="fa-users" title="Clientes" tab="CLIENTES" color="bg-green-50 text-green-600" />
            <MenuCard icon="fa-coins" title="Comissoes" tab="COMISSOES" color="bg-yellow-50 text-yellow-600" />
            {/* BLOCO 254: CAIXA UNIFICADO — um único ícone/tela para o caixa de
                TODOS os vendedores (David incluso). Regra: somente pronta
                entrega, à vista recebido na hora, dinheiro e pix. */}
            <MenuCard icon="fa-sack-dollar" title="Caixa Vendedores" tab="CAIXA_VENDEDOR" color="bg-amber-50 text-amber-600" />
            <MenuCard icon="fa-users-gear" title="Vendedores" tab="VENDEDORES" color="bg-purple-50 text-purple-600" />
            <MenuCard icon="fa-receipt" title="Vendas Realizadas" tab="HISTORY" color="bg-red-50 text-red-600" />
            <MenuCard icon="fa-calendar-days" title="Roteiro" tab="ROTEIRO" color="bg-indigo-50 text-indigo-600" />
            <MenuCard icon="fa-chart-line" title="Relatórios" tab="REPORTS" color="bg-emerald-50 text-emerald-600" />
            {/* BLOCO 79: Lucro por Rota — a conta do dono ao vivo */}
            <MenuCard icon="fa-piggy-bank" title="Lucro por Rota" tab="LUCRO" color="bg-amber-50 text-amber-600" />
            <MenuCard icon="fa-file-invoice-dollar" title="Contas a Receber" tab="CONTAS_RECEBER" color="bg-rose-50 text-rose-600" />
            {/* BLOCO 219: telemetria da baixa automática (boletos/pix/caixa) + sync na mão */}
            <MenuCard icon="fa-arrows-rotate" title="Baixa Automática" tab="CONCILIACAO" color="bg-cyan-50 text-cyan-600" />
            {/* BLOCO 221: LOG DE BAIXAS em tela limpa + badge com avisos não lidos */}
            <MenuCard icon="fa-clipboard-list" title="Log de Baixas" tab="LOG_BAIXAS" color="bg-teal-50 text-teal-600" badge={badgeAvisos} />
            <MenuCard icon="fa-clipboard-check" title="Comprovantes Pix" tab="COMPROVANTES" color="bg-teal-50 text-teal-600" badge={comprovantesBadge} />
            <MenuCard icon="fa-truck" title="Entregas" tab="ENTREGAS" color="bg-emerald-50 text-emerald-600" />
            <MenuCard icon="fa-database" title="Backup" tab="BACKUP" color="bg-gray-100 text-gray-600" />
            <MenuCard icon="fa-gear" title="Configurações" tab="SETTINGS" color="bg-slate-50 text-slate-600" />
          </div>
        </div>
      )}

      {/* ====================================================================
          BLOCO 191 (regra do dono): ABA PORTAIS — botões para TODOS os
          portais do sistema num lugar só: Portal Fiscal, Portal do Cliente,
          Portal de Entradas, Portal de Produtos (balanço entrada x saída) e
          o Portal Financeiro (balanço geral da empresa, custos e logs).
          BLOCO 205 (regra do dono): PORTAL DE COBRANCAS — boletos atrasados
          buscados na API do Banco Inter + mensagem personalizada de cobrança.
          ==================================================================== */}
      {activeTab === 'PORTAIS' && (
        <div className="space-y-5">
          <header className="px-1 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-violet-100 text-violet-600 flex items-center justify-center shrink-0"><i className="fa-solid fa-sitemap text-sm"></i></span>
            <div className="flex flex-col gap-0.5 min-w-0">
              <h2 className="text-xl font-black text-gray-800 tracking-tight leading-none">Portais</h2>
              <p className="text-[10px] font-black uppercase text-gray-400">Todos os portais do sistema — abre em nova aba (mesmo PIN do admin)</p>
            </div>
          </header>

          <div className="space-y-3">
            <a href="/notas" target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 bg-emerald-600 text-white rounded-3xl px-5 py-5 shadow-lg active:scale-[0.98] transition-transform">
              <span className="w-12 h-12 rounded-2xl bg-white/15 flex items-center justify-center shrink-0"><i className="fa-solid fa-file-invoice text-xl"></i></span>
              <span className="flex-1 flex flex-col items-start">
                <span className="text-sm font-black uppercase tracking-widest">Portal Fiscal</span>
                <span className="text-[9px] font-bold opacity-80 leading-snug">Notas de saída · DANFE/XML · emitir, avulsas, XML de terceiros e cancelamento</span>
              </span>
              <i className="fa-solid fa-up-right-from-square text-xs opacity-70"></i>
            </a>

            <a href="/financeiro" target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 bg-blue-700 text-white rounded-3xl px-5 py-5 shadow-lg active:scale-[0.98] transition-transform">
              <span className="w-12 h-12 rounded-2xl bg-white/15 flex items-center justify-center shrink-0"><i className="fa-solid fa-file-invoice-dollar text-xl"></i></span>
              <span className="flex-1 flex flex-col items-start">
                <span className="text-sm font-black uppercase tracking-widest">Portal Financeiro</span>
                <span className="text-[9px] font-bold opacity-80 leading-snug">Balanço geral · entradas e saídas de valores · custos lançados · logs e caixa</span>
              </span>
              <i className="fa-solid fa-up-right-from-square text-xs opacity-70"></i>
            </a>

            {/* BLOCO 205 (regra do dono): PORTAL DE COBRANCAS — boletos atrasados do Inter */}
            <a href="/cobrancas" target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 bg-rose-600 text-white rounded-3xl px-5 py-5 shadow-lg active:scale-[0.98] transition-transform">
              <span className="w-12 h-12 rounded-2xl bg-white/15 flex items-center justify-center shrink-0"><i className="fa-solid fa-bell text-xl"></i></span>
              <span className="flex-1 flex flex-col items-start">
                <span className="text-sm font-black uppercase tracking-widest">Portal de Cobranças</span>
                <span className="text-[9px] font-bold opacity-80 leading-snug">Boletos atrasados (API do Inter) · mensagem de cobrança personalizada · WhatsApp em 1 toque</span>
              </span>
              <i className="fa-solid fa-up-right-from-square text-xs opacity-70"></i>
            </a>

            <a href="/entradas" target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 bg-teal-600 text-white rounded-3xl px-5 py-5 shadow-lg active:scale-[0.98] transition-transform">
              <span className="w-12 h-12 rounded-2xl bg-white/15 flex items-center justify-center shrink-0"><i className="fa-solid fa-file-import text-xl"></i></span>
              <span className="flex-1 flex flex-col items-start">
                <span className="text-sm font-black uppercase tracking-widest">Portal de Entradas</span>
                <span className="text-[9px] font-bold opacity-80 leading-snug">XML de fornecedores · vincular produtos · dar entrada no estoque</span>
              </span>
              <i className="fa-solid fa-up-right-from-square text-xs opacity-70"></i>
            </a>

            <a href="/produtos-balanco" target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 bg-amber-600 text-white rounded-3xl px-5 py-5 shadow-lg active:scale-[0.98] transition-transform">
              <span className="w-12 h-12 rounded-2xl bg-white/15 flex items-center justify-center shrink-0"><i className="fa-solid fa-boxes-stacked text-xl"></i></span>
              <span className="flex-1 flex flex-col items-start">
                <span className="text-sm font-black uppercase tracking-widest">Portal de Produtos</span>
                <span className="text-[9px] font-bold opacity-80 leading-snug">Balanço: tudo que ENTROU com nota x tudo que SAIU com nota · alerta de saída sem entrada</span>
              </span>
              <i className="fa-solid fa-up-right-from-square text-xs opacity-70"></i>
            </a>

            <button onClick={() => setActiveTab('CATALOGO_PORTAL')} className="w-full flex items-center gap-3 bg-green-600 text-white rounded-3xl px-5 py-5 shadow-lg active:scale-[0.98] transition-transform text-left">
              <span className="w-12 h-12 rounded-2xl bg-white/15 flex items-center justify-center shrink-0"><i className="fa-solid fa-store text-xl"></i></span>
              <span className="flex-1 flex flex-col items-start">
                <span className="text-sm font-black uppercase tracking-widest">Portal do Cliente</span>
                {/* BLOCO 208: o QR do cupom saiu (pedido do dono) — o portal do
                    cliente segue existindo (extrato/catálogo/pedido). */}
                <span className="text-[9px] font-bold opacity-80 leading-snug">Catálogo que o cliente acessa pelo portal — gerenciar aqui dentro</span>
              </span>
              <i className="fa-solid fa-arrow-right text-xs opacity-70"></i>
            </button>
          </div>

          {/* outros portais fiscais (gêmeos) */}
          <div className="grid grid-cols-3 gap-2 px-1">
            <a href="/fiscal-produtos" target="_blank" rel="noopener noreferrer" className="bg-white rounded-2xl border border-gray-100 shadow-sm p-3 flex flex-col items-center gap-1.5 text-center active:scale-95 transition-transform"><i className="fa-solid fa-clipboard-list text-amber-500"></i><span className="text-[8px] font-black uppercase text-gray-600">Produtos Fiscais</span></a>
            <a href="/fiscal-clientes" target="_blank" rel="noopener noreferrer" className="bg-white rounded-2xl border border-gray-100 shadow-sm p-3 flex flex-col items-center gap-1.5 text-center active:scale-95 transition-transform"><i className="fa-solid fa-address-card text-teal-500"></i><span className="text-[8px] font-black uppercase text-gray-600">Clientes Fiscais</span></a>
            <a href="/fiscal-notas-especiais" target="_blank" rel="noopener noreferrer" className="bg-white rounded-2xl border border-gray-100 shadow-sm p-3 flex flex-col items-center gap-1.5 text-center active:scale-95 transition-transform"><i className="fa-solid fa-file-pen text-rose-500"></i><span className="text-[8px] font-black uppercase text-gray-600">Notas Especiais</span></a>
          </div>
          <p className="text-[9px] font-bold text-gray-400 leading-snug px-1">Todos os portais usam o MESMO PIN de admin. O Portal de Produtos mostra o balanço entrada x saída com nota e ALARMA produto com saída que não tem entrada.</p>
        </div>
      )}

      {/* ====================================================================
          BLOCO 145 (regra do dono): a aba virou PORTAL FISCAL. As notas que
          estavam em outros sistemas JÁ FORAM BATIDAS lá — a lista de
          pendências/avisos foi EXCLUÍDA do app. Aqui fica SOMENTE o botão
          de acesso ao portal (/notas): emissão, DANFE/XML, avulsas, XML de
          terceiros e cancelamento dentro do prazo SEFAZ.
          ==================================================================== */}
      {activeTab === 'NOTAS_PENDENTES' && (
        <div className="space-y-4">
          <header className="px-1 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 border border-blue-100 flex items-center justify-center shrink-0"><i className="fa-solid fa-file-invoice text-sm"></i></span>
            <div className="flex flex-col gap-0.5 min-w-0">
              <h2 className="text-xl font-black text-gray-800 tracking-tight leading-none">Portal Fiscal</h2>
              <p className="text-[10px] font-black uppercase text-gray-400">Notas de saída — emissão, DANFE/XML e cancelamento</p>
            </div>
          </header>
          <a href="/notas" target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 bg-blue-600 text-white rounded-3xl px-5 py-6 shadow-lg active:scale-[0.98] transition-transform">
            <span className="w-12 h-12 rounded-2xl bg-white/15 flex items-center justify-center shrink-0"><i className="fa-solid fa-file-invoice text-xl"></i></span>
            <span className="flex-1 flex flex-col items-start">
              <span className="text-sm font-black uppercase tracking-widest">Acessar o Portal Fiscal</span>
              <span className="text-[9px] font-bold opacity-80 leading-snug">Notas do app · avulsas · XML de terceiros — PDF, XML, emitir e cancelar</span>
            </span>
            <i className="fa-solid fa-up-right-from-square text-xs opacity-70"></i>
          </a>
          <p className="text-[9px] font-bold text-gray-400 leading-snug px-1">As notas pendentes saíram do app: as notas de saída que estavam em outros sistemas JÁ FORAM BATIDAS lá. O cancelamento na SEFAZ exclui a venda, repõe o estoque e cancela o boleto automaticamente.</p>
        </div>
      )}

      {/* ====================================================================
          BLOCO 149 (regra do dono): PORTAL DE ENTRADAS — mesmo padrão do
          Portal Fiscal. A aba XML → Produtos migrou para o portal /entradas:
          entrada por LOTE de XMLs, organização por nota e vinculação com
          produtos existentes + entrada no estoque com 1 clique.
          ==================================================================== */}
      {activeTab === 'ENTRADAS' && (
        <div className="space-y-4">
          <header className="px-1 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-teal-50 text-teal-600 border border-teal-100 flex items-center justify-center shrink-0"><i className="fa-solid fa-file-import text-sm"></i></span>
            <div className="flex flex-col gap-0.5 min-w-0">
              <h2 className="text-xl font-black text-gray-800 tracking-tight leading-none">Portal de Entradas</h2>
              <p className="text-[10px] font-black uppercase text-gray-400">Notas XML de fornecedores — lote, vinculação e estoque</p>
            </div>
          </header>
          <a href="/entradas" target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 bg-teal-600 text-white rounded-3xl px-5 py-6 shadow-lg active:scale-[0.98] transition-transform">
            <span className="w-12 h-12 rounded-2xl bg-white/15 flex items-center justify-center shrink-0"><i className="fa-solid fa-file-import text-xl"></i></span>
            <span className="flex-1 flex flex-col items-start">
              <span className="text-sm font-black uppercase tracking-widest">Acessar o Portal de Entradas</span>
              <span className="text-[9px] font-bold opacity-80 leading-snug">XML de fornecedores · entrada por lote · vincular produtos · dar entrada no estoque</span>
            </span>
            <i className="fa-solid fa-up-right-from-square text-xs opacity-70"></i>
          </a>
          <p className="text-[9px] font-bold text-gray-400 leading-snug px-1">Arraste vários XMLs (ou .zip) de uma vez — cada nota vira UMA linha. Expanda a linha para conferir os itens, vincule aos produtos do catálogo e dê entrada no estoque com 1 clique.</p>
        </div>
      )}

      {/* ====================================================================
          BLOCO 156 (regra do dono): PRODUTOS FISCAIS — lista EDITÁVEL de TODOS
          os produtos com NCM, CEST, CFOP, EAN, unidade e origem. Portal próprio
          (/fiscal-produtos) no mesmo padrão do Portal Fiscal e de Entradas:
          PIN do admin, tabela planilha, validação SEFAZ na digitação e SALVAR
          TUDO. O que é gravado aqui sai EXATAMENTE na NF-e/NFC-e.
          ==================================================================== */}
      {activeTab === 'FISCAL_PRODUTOS' && (
        <div className="space-y-4">
          <header className="px-1 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-amber-50 text-amber-600 border border-amber-100 flex items-center justify-center shrink-0"><i className="fa-solid fa-clipboard-list text-sm"></i></span>
            <div className="flex flex-col gap-0.5 min-w-0">
              <h2 className="text-xl font-black text-gray-800 tracking-tight leading-none">Produtos Fiscais</h2>
              <p className="text-[10px] font-black uppercase text-gray-400">NCM · CEST · CFOP — lista editável do catálogo</p>
            </div>
          </header>
          <a href="/fiscal-produtos" target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 bg-amber-600 text-white rounded-3xl px-5 py-6 shadow-lg active:scale-[0.98] transition-transform">
            <span className="w-12 h-12 rounded-2xl bg-white/15 flex items-center justify-center shrink-0"><i className="fa-solid fa-clipboard-list text-xl"></i></span>
            <span className="flex-1 flex flex-col items-start">
              <span className="text-sm font-black uppercase tracking-widest">Abrir Lista Editável</span>
              <span className="text-[9px] font-bold opacity-80 leading-snug">Todo o catálogo em planilha · NCM, CEST, CFOP, EAN, unidade e origem · valida SEFAZ na digitação · salvar tudo de uma vez · exportar CSV</span>
            </span>
            <i className="fa-solid fa-up-right-from-square text-xs opacity-70"></i>
          </a>
          <p className="text-[9px] font-bold text-gray-400 leading-snug px-1">Os códigos gravados aqui são os que saem na NF-e/NFC-e. Produto SEM NCM sai na nota com o código genérico 21069090 — complete pelo filtro "sem NCM" do portal antes de emitir.</p>
        </div>
      )}

      {/* ====================================================================
          BLOCO 174 (regra do dono): CLIENTES FISCAIS — portal gêmeo do de
          Produtos (/fiscal-clientes): TUDO que a NF-e/NFC-e e o BOLETO do
          Inter usam do destinatário. Nome e CEP editáveis (o boleto EXIGE o
          CEP e a fila não puxava), o resto dos fiscais visível para conferir.
          ==================================================================== */}
      {activeTab === 'FISCAL_CLIENTES' && (
        <div className="space-y-4">
          <header className="px-1 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-teal-50 text-teal-600 border border-teal-100 flex items-center justify-center shrink-0"><i className="fa-solid fa-address-card text-sm"></i></span>
            <div className="flex flex-col gap-0.5 min-w-0">
              <h2 className="text-xl font-black text-gray-800 tracking-tight leading-none">Clientes Fiscais</h2>
              <p className="text-[10px] font-black uppercase text-gray-400">Nome · CEP — dados do destinatário editáveis</p>
            </div>
          </header>
          <a href="/fiscal-clientes" target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 bg-teal-600 text-white rounded-3xl px-5 py-6 shadow-lg active:scale-[0.98] transition-transform">
            <span className="w-12 h-12 rounded-2xl bg-white/15 flex items-center justify-center shrink-0"><i className="fa-solid fa-address-card text-xl"></i></span>
            <span className="flex-1 flex flex-col items-start">
              <span className="text-sm font-black uppercase tracking-widest">Abrir Lista Editável</span>
              <span className="text-[9px] font-bold opacity-80 leading-snug">Todo o cadastro em planilha · nome e CEP editáveis · CNPJ, IE, município e UF para conferir · filtra quem está SEM CEP (boleto exige) · exportar CSV</span>
            </span>
            <i className="fa-solid fa-up-right-from-square text-xs opacity-70"></i>
          </a>
          <p className="text-[9px] font-bold text-gray-400 leading-snug px-1">O CEP gravado aqui é o que o BOLETO do Inter usa ao gerar a cobrança — cliente sem CEP força a digitação no PDV. Use o filtro "sem CEP" do portal para completar os cadastros.</p>
        </div>
      )}

      {/* ====================================================================
          BLOCO 182 (pedido do dono): NOTAS ESPECIAIS — devolução, bonificação
          e qualquer nota MANUAL. Wizard mobile-first (/fiscal-notas-especiais):
          destinatário → produtos → CFOP 5202/6202 automático, CSOSN 900,
          alíquota e tPag 90 SEM PAGAMENTO. A nota autorizada nasce como AVULSA
          no Portal Fiscal com DANFE/XML e cancelamento dentro do prazo.
          ==================================================================== */}
      {activeTab === 'NOTAS_ESPECIAIS' && (
        <div className="space-y-4">
          <header className="px-1 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-rose-50 text-rose-600 border border-rose-100 flex items-center justify-center shrink-0"><i className="fa-solid fa-file-pen text-sm"></i></span>
            <div className="flex flex-col gap-0.5 min-w-0">
              <h2 className="text-xl font-black text-gray-800 tracking-tight leading-none">Notas Especiais</h2>
              <p className="text-[10px] font-black uppercase text-gray-400">Devolução · Bonificação · Nota 100% manual</p>
            </div>
          </header>
          <a href="/fiscal-notas-especiais" target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 bg-rose-600 text-white rounded-3xl px-5 py-6 shadow-lg active:scale-[0.98] transition-transform">
            <span className="w-12 h-12 rounded-2xl bg-white/15 flex items-center justify-center shrink-0"><i className="fa-solid fa-file-pen text-xl"></i></span>
            <span className="flex-1 flex flex-col items-start">
              <span className="text-sm font-black uppercase tracking-widest">Emitir Nota Especial</span>
              <span className="text-[9px] font-bold opacity-80 leading-snug">Devolução/fornecedor (CFOP 5202→6202 automático), bonificação (5910), CSOSN 900, alíquota editável e nota SEM PAGAMENTO — feita para o CELULAR, wizard de 4 passos</span>
            </span>
            <i className="fa-solid fa-up-right-from-square text-xs opacity-70"></i>
          </a>
          <p className="text-[9px] font-bold text-gray-400 leading-snug px-1">A nota autorizada entra como AVULSA no Portal Fiscal com DANFE/XML e cancelamento dentro do prazo SEFAZ (NF-e: 24h). PIN do admin abre a tela.</p>
        </div>
      )}

      {activeTab === 'CATALOGO' && (
        <div className="space-y-4">
          <div className="px-2 flex items-center justify-between gap-2 flex-wrap"><div className="flex items-center gap-2.5"><span className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 border border-blue-100 flex items-center justify-center shrink-0"><i className="fa-solid fa-boxes-stacked text-sm"></i></span><h2 className="text-xl sm:text-2xl font-black text-gray-800 tracking-tight">Estoque Central</h2></div><div className="flex gap-2"><button onClick={() => handleOpenProduct('NEW')} className="bg-blue-600 text-white w-12 h-12 rounded-2xl flex items-center justify-center shadow-lg active:scale-90 transition-transform"><i className="fa-solid fa-plus text-lg"></i></button></div></div>
          <div className="px-1"><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar produto..." className="w-full p-4 bg-white border border-gray-100 rounded-2xl shadow-sm text-sm focus:ring-2 focus:ring-blue-100 outline-none" /></div>
          {/* BLOCO 63: ordem do Estoque Central = kanban (arraste pelo grip a
              esquerda do card). Solto, grava e vale pro PDV na hora. */}
          {filteredProducts.length > 1 && (
            <p className="text-[9px] font-bold text-slate-400 uppercase px-1 flex items-center gap-1.5">
              <i className="fa-solid fa-hand-pointer"></i>Dica: arraste o produto pelo grip para mudar a ordem no PDV.
            </p>
          )}
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={onDragEndProduto}
            measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}>
            <SortableContext items={filteredProducts.map(p => p.id)} strategy={verticalListSortingStrategy}>
              <div className="space-y-2">
                {filteredProducts.map(p => (
                  <SortableProduto key={p.id} p={p} />
                ))}
              </div>
            </SortableContext>
          </DndContext>
        </div>
      )}

      {activeTab === 'CATALOGO_PORTAL' && (
        <PortalSenhaGate titulo="Portal do Cliente" subtitulo="Gestão do catálogo — mesmo PIN do admin" icone="fa-store" accent="bg-green-600">
          <GestaoCatalogoPortal
            products={props.products}
            orderedProductIds={props.orderedProductIds}
            setOrderedProductIds={props.setOrderedProductIds}
            portalOrderIds={props.portalOrderIds}
            setPortalOrderIds={props.setPortalOrderIds}
            updateProduct={props.updateProduct}
            showToast={showToast}
          />
        </PortalSenhaGate>
      )}

      {activeTab === 'FISCAL_XML' && <FiscalXml products={props.products} showToast={showToast} />}

      {activeTab === 'CATEGORIAS' && (
        <div className="space-y-6 py-4">
          <div className="px-2 flex justify-between items-center"><h2 className="text-2xl font-black text-gray-800 tracking-tight">Categorias & Subs</h2></div>
          <div className="bg-white p-6 rounded-[2rem] shadow-sm border border-gray-100 space-y-6">
            <div className="flex gap-2">
              <input value={newCatName} onChange={e => setNewCatName(e.target.value)} placeholder={editingCategory ? "Editar nome..." : "Nome da Categoria"} className="flex-1 p-4 bg-gray-50 border border-gray-100 rounded-2xl font-bold uppercase outline-none focus:ring-2 focus:ring-indigo-100" />
              {editingCategory ? (
                <div className="flex gap-2">
                   <button onClick={handleUpdateCategoryName} className="bg-emerald-600 text-white w-14 h-14 rounded-2xl flex items-center justify-center shadow-lg active:scale-95 transition-all"><i className="fa-solid fa-check"></i></button>
                   <button onClick={() => { setEditingCategory(null); setNewCatName(''); }} className="bg-gray-400 text-white w-14 h-14 rounded-2xl flex items-center justify-center shadow-lg active:scale-95 transition-all"><i className="fa-solid fa-xmark"></i></button>
                </div>
              ) : (
                <button onClick={handleAddCategory} className="bg-blue-600 text-white w-14 h-14 rounded-2xl flex items-center justify-center shadow-lg active:scale-95 transition-all"><i className="fa-solid fa-plus"></i></button>
              )}
            </div>
            <div className="grid gap-3">
              {props.categories.map(cat => (
                <div key={cat.id} className="space-y-2">
                  <div className="flex items-center bg-gray-50 p-4 rounded-3xl border border-gray-100">
                    <div className="flex flex-col gap-1 mr-4">
                      <button onClick={() => moveCategory(cat.id, 'UP')} className="w-8 h-8 bg-white border text-gray-400 rounded-lg flex items-center justify-center active:scale-90"><i className="fa-solid fa-chevron-up text-[10px]"></i></button>
                      <button onClick={() => moveCategory(cat.id, 'DOWN')} className="w-8 h-8 bg-white border text-gray-400 rounded-lg flex items-center justify-center active:scale-90"><i className="fa-solid fa-chevron-down text-[10px]"></i></button>
                    </div>
                    <span className="flex-1 font-black text-sm uppercase text-gray-700 cursor-pointer" onClick={() => setExpandedCategorySub(expandedCategorySub === cat.id ? null : cat.id)}>
                      {cat.name} 
                      <span className="ml-2 text-[10px] text-indigo-400 font-bold">({props.subcategories.filter(s => s.categoryId === cat.id).length})</span>
                    </span>
                    <div className="flex items-center gap-2">
                      <button onClick={() => setExpandedCategorySub(expandedCategorySub === cat.id ? null : cat.id)} className={`w-10 h-10 rounded-xl flex items-center justify-center active:scale-90 border shadow-sm ${expandedCategorySub === cat.id ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-indigo-400 border-gray-100'}`}><i className="fa-solid fa-list-ul text-xs"></i></button>
                      <button onClick={() => { setEditingCategory(cat); setNewCatName(cat.name); }} className="w-10 h-10 bg-blue-50 text-blue-600 rounded-xl flex items-center justify-center active:scale-90 border border-blue-100 shadow-sm"><i className="fa-solid fa-pencil text-xs"></i></button>
                      {cat.name !== 'Elma Chips' && (
                        <button onClick={() => setConfirmDelete({ id: cat.id, type: 'CATEGORY', name: cat.name })} className="w-10 h-10 bg-rose-50 text-rose-500 rounded-xl flex items-center justify-center active:scale-90 border border-rose-100 shadow-sm"><i className="fa-solid fa-trash-can text-xs"></i></button>
                      )}
                    </div>
                  </div>
                  
                  {expandedCategorySub === cat.id && (
                    <div className="ml-8 p-4 bg-indigo-50/30 rounded-2xl space-y-3 animate-in slide-in-from-top-2 duration-300">
                      <div className="flex gap-2">
                        <input value={newSubName} onChange={e => setNewSubName(e.target.value)} placeholder={editingSub ? "Editar sub..." : "Nova Subcategoria"} className="flex-1 p-3 bg-white border border-indigo-100 rounded-xl font-bold uppercase text-[10px] outline-none" />
                        {editingSub ? (
                          <div className="flex gap-1">
                             <button onClick={handleUpdateSubName} className="bg-emerald-600 text-white w-10 h-10 rounded-xl flex items-center justify-center active:scale-95"><i className="fa-solid fa-check text-xs"></i></button>
                             <button onClick={() => { setEditingSub(null); setNewSubName(''); }} className="bg-gray-400 text-white w-10 h-10 rounded-xl flex items-center justify-center active:scale-95"><i className="fa-solid fa-xmark text-xs"></i></button>
                          </div>
                        ) : (
                          <button onClick={() => handleAddSubcategory(cat.id)} className="bg-indigo-600 text-white w-10 h-10 rounded-xl flex items-center justify-center active:scale-95"><i className="fa-solid fa-plus text-xs"></i></button>
                        )}
                      </div>
                      <div className="grid gap-2">
                        {props.subcategories.filter(s => s.categoryId === cat.id).map(sub => (
                          <div key={sub.id} className="flex items-center bg-white p-3 rounded-xl border border-indigo-100">
                            <span className="flex-1 font-bold text-[10px] uppercase text-gray-600">{sub.name}</span>
                            <div className="flex gap-1">
                              <button onClick={() => { setEditingSub(sub); setNewSubName(sub.name); }} className="w-8 h-8 text-blue-400 hover:text-blue-600"><i className="fa-solid fa-pencil text-[10px]"></i></button>
                              <button onClick={() => setConfirmDelete({ id: sub.id, type: 'SUBCATEGORY', name: sub.name })} className="w-8 h-8 text-rose-400 hover:text-rose-600"><i className="fa-solid fa-trash-can text-[10px]"></i></button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'CARGAS' && (
        <div className="space-y-4">
          <div className="px-2 flex items-center gap-2.5"><span className="w-9 h-9 rounded-xl bg-orange-50 text-orange-600 border border-orange-100 flex items-center justify-center shrink-0"><i className="fa-solid fa-truck-ramp-box text-sm"></i></span><h2 className="text-2xl font-black text-gray-800 tracking-tight">Cargas</h2></div>
          {/* BLOCO 283 — CARGAS ENVIADAS AGUARDANDO ACEITE: o central JÁ descontou
              no envio (regra do dono: "toda vez que carrega na van tem que
              descontar do estoque central"). Cancelar devolve as unidades. */}
          {(props.cargasPendentes || []).length > 0 && (
            <div className="rounded-3xl border border-orange-200 bg-orange-50 p-4 space-y-2">
              <div className="flex items-center gap-2">
                <i className="fa-solid fa-hourglass-half text-orange-600 text-sm"></i>
                <p className="text-[10px] font-black uppercase text-orange-800">Cargas enviadas — aguardando aceite</p>
              </div>
              {(props.cargasPendentes || []).map(pend => {
                const vendedor = props.users.find(u => u.id === pend.vendedorId);
                const unidades = (pend.itens || []).reduce((a, i) => a + (i.quantidade || 0), 0);
                const dtOk = pend.data instanceof Date && !isNaN(pend.data.getTime());
                return (
                  <div key={pend.id} className="bg-white rounded-2xl border border-orange-100 p-3 flex items-center gap-2">
                    <div className="flex-1 min-w-0">
                      <p className="text-[11px] font-black text-gray-800 uppercase truncate">{vendedor?.nome || 'Vendedor'}</p>
                      <p className="text-[9px] font-bold text-gray-400">{unidades} un.{dtOk ? ` · enviada ${pend.data.toLocaleDateString('pt-BR')}` : ''}</p>
                      <p className="text-[8px] font-bold text-gray-400 leading-snug">{pend.casaBaixada === false ? 'Carga antiga: o desconto acontece quando o vendedor aceitar.' : 'Estoque central já descontou no envio — cancelar devolve as unidades.'}</p>
                    </div>
                    {props.cancelarCargaPendente && (
                      <button onClick={() => setConfirmAction({ title: 'Cancelar carga', message: 'Cancelar esta carga pendente? As unidades debitadas do estoque central voltam para a casa.', icon: 'fa-solid fa-triangle-exclamation', iconColor: 'text-amber-400', type: 'danger', onConfirm: () => { setConfirmAction(null); props.cancelarCargaPendente!(pend.id).then(r => { if (r?.ok) showToast(r.mensagem || 'Carga cancelada — unidades de volta no central.'); else showToast(r?.erro || 'Erro ao cancelar a carga.', 'error'); }); } })}
                        className="shrink-0 px-3 py-2 rounded-xl text-[9px] font-black uppercase bg-rose-50 text-rose-600 border border-rose-200 active:scale-95">
                        Cancelar
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          <div className="px-1 space-y-3">
            <select value={selectedVendedorId} onChange={e => setSelectedVendedorId(e.target.value)} className="w-full p-4 bg-white border border-gray-100 rounded-2xl shadow-sm text-sm font-bold uppercase outline-none focus:ring-2 focus:ring-orange-100">
              <option value="">Selecione um Vendedor</option>
              {props.users.filter(u => u.role === 'VENDEDOR').map(u => (<option key={u.id} value={u.id}>{u.nome} - {formatRouteName(u.rota)}</option>))}
            </select>
          </div>
          {selectedVendedorId && (
            <>
              {/* BLOCO 217: o seletor de MODO DA VAN (Estoque 1 — COM NF /
                  Estoque 2 — SEM NF) foi REMOVIDO junto com a regra — a carga
                  é única e sai sempre do ESTOQUE CENTRAL. */}
              {/* ==================================================================
                  BLOCO 215 — REMESSA FISCAL DA CARGA (pedido do dono: "carregamos
                  50cxs... lá em carga será gerado um documento... quando eu clicar
                  em devolver será feita a devolução tudo automaticamente").
                  CARGA = NF-e 5949 REMESSA PARA VENDA AMBULANTE (sem pagamento).
                  DEVOLVER = NF-e de ENTRADA 1949 referenciando a remessa +
                  estoque voltando para a casa — tudo automático.
                  ================================================================== */}
              <div className={`rounded-3xl border p-4 space-y-3 ${fiscalCarga?.remessaAtiva?.status === 'AUTORIZADA' ? 'border-emerald-200 bg-emerald-50/40' : 'border-violet-200 bg-violet-50/40'}`}>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-9 h-9 rounded-xl bg-white text-violet-600 border border-violet-100 flex items-center justify-center shrink-0"><i className={`fa-solid ${fiscalLoading ? 'fa-spinner fa-spin' : 'fa-file-export'} text-sm`}></i></span>
                    <div className="min-w-0">
                      <h3 className="text-[11px] font-black text-gray-800 uppercase leading-tight">Remessa Fiscal da Carga</h3>
                      <p className="text-[8.5px] font-bold text-gray-400 leading-snug">NF-e 5949 · Remessa p/ venda ambulante · sem pagamento</p>
                    </div>
                  </div>
                  {fiscalCarga?.remessaAtiva && (
                    <span className={`text-[8px] font-black uppercase px-2 py-1 rounded-lg shrink-0 ${fiscalCarga.remessaAtiva.status === 'AUTORIZADA' ? 'bg-emerald-600 text-white' : fiscalCarga.remessaAtiva.status === 'EMITINDO' ? 'bg-amber-400 text-amber-900' : 'bg-rose-600 text-white'}`}>
                      {fiscalCarga.remessaAtiva.status}
                      {fiscalCarga.remessaAtiva.nota_numero ? ` · NF ${fiscalCarga.remessaAtiva.nota_numero}` : ''}
                    </span>
                  )}
                </div>

                {fiscalCarga && fiscalCarga.tabelaOk === false && (
                  <p className="text-[9px] font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded-xl p-2.5"><i className="fa-solid fa-database mr-1"></i>{fiscalCarga.aviso}</p>
                )}
                {fiscalCarga && fiscalCarga.emitenteIncompleto && fiscalCarga.emitenteIncompleto.length > 0 && (
                  <p className="text-[9px] font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-2.5"><i className="fa-solid fa-id-card mr-1"></i>Emitente incompleto ({fiscalCarga.emitenteIncompleto.join(', ')}) — preencha em Configurações &gt; ERP Fiscal para emitir.</p>
                )}
                {fiscalCarga && !fiscalCarga.focus.configurado && fiscalCarga.tabelaOk !== false && (
                  <p className="text-[9px] font-bold text-gray-600 bg-white border border-gray-200 rounded-xl p-2.5"><i className="fa-solid fa-plug mr-1"></i>Focus não configurada: o fluxo gera RASCUNHO + DOCUMENTO DE PORTE — o contador emite a NF-e. Ligue FOCUS_NFE_TOKEN para emissão automática.</p>
                )}
                {fiscalCarga?.remessaAtiva?.status === 'REJEITADA' && (
                  <p className="text-[9px] font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-2.5 break-words"><i className="fa-solid fa-triangle-exclamation mr-1"></i>{fiscalCarga.remessaAtiva.erro || 'Rejeitada pela SEFAZ'}</p>
                )}
                {fiscalCarga?.remessaAtiva?.status === 'AUTORIZADA' && (
                  <p className="text-[8.5px] font-bold text-emerald-800 leading-snug break-words">Chave: {fiscalCarga.remessaAtiva.nota_chave || '—'} · Ref: {fiscalCarga.remessaAtiva.focus_ref}</p>
                )}

                {/* BLOCO 237 — TOTAL CARREGADO (sempre visível): o que já foi
                    carregado EM NOTAS × o que está NA VAN × o que é NOVO SEM NOTA
                    (cada acréscimo vira OUTRA remessa só com o adicionado). */}
                <div className="grid grid-cols-3 gap-1.5">
                  <div className="bg-white rounded-xl border border-violet-100 p-2 text-center">
                    <p className="text-[7px] font-black text-gray-400 uppercase leading-tight">Carregado<br />(em notas)</p>
                    <p className="text-[14px] font-black text-violet-700 leading-tight">{fiscalCarga?.unidadesCobertas ?? 0}<span className="text-[8px] font-bold text-gray-400"> un.</span></p>
                  </div>
                  <div className="bg-white rounded-xl border border-orange-100 p-2 text-center">
                    <p className="text-[7px] font-black text-gray-400 uppercase leading-tight">Na van<br />agora</p>
                    <p className="text-[14px] font-black text-orange-600 leading-tight">{fiscalCarga?.unidadesVan ?? 0}<span className="text-[8px] font-bold text-gray-400"> un.</span></p>
                  </div>
                  <div className={`rounded-xl border p-2 text-center ${((fiscalCarga?.unidadesNovoSemNota ?? 0) > 0) ? 'bg-rose-50 border-rose-200' : 'bg-white border-gray-100'}`}>
                    <p className={`text-[7px] font-black uppercase leading-tight ${((fiscalCarga?.unidadesNovoSemNota ?? 0) > 0) ? 'text-rose-500' : 'text-gray-400'}`}>Novo<br />sem nota</p>
                    <p className={`text-[14px] font-black leading-tight ${((fiscalCarga?.unidadesNovoSemNota ?? 0) > 0) ? 'text-rose-600' : 'text-gray-500'}`}>{fiscalCarga?.unidadesNovoSemNota ?? 0}<span className="text-[8px] font-bold text-gray-400"> un.</span></p>
                  </div>
                </div>
                {((fiscalCarga?.unidadesNovoSemNota ?? 0) > 0) && (
                  <p className="text-[8.5px] font-black text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-2 leading-snug"><i className="fa-solid fa-file-circle-plus mr-1"></i>Existem {fiscalCarga?.unidadesNovoSemNota} un. NOVAS sem nota — o GERAR REMESSA emite OUTRA NF-e só com elas (carga nova = nota nova = porte novo).</p>
                )}

                <div className="flex items-center gap-2 flex-wrap">
                  <label className="text-[8px] font-black text-gray-400 uppercase shrink-0">Jornada</label>
                  <select value={diasJornada} onChange={e => setDiasJornada(Number(e.target.value))} className="text-[10px] font-black bg-white border border-gray-200 rounded-xl px-2 py-2 outline-none">
                    {[1, 2, 3, 5, 7, 10, 14].map(d => <option key={d} value={d}>{d} dia{d > 1 ? 's' : ''}</option>)}
                  </select>
                  <label className="text-[8px] font-black text-gray-400 uppercase ml-1">Peso (kg)</label>
                  <input type="number" min={0} step="0.1" value={pesoKgCarga} onChange={e => setPesoKgCarga(e.target.value)} placeholder="opcional" className="w-20 py-2 px-2 bg-white border border-gray-200 rounded-xl text-[10px] font-black outline-none" />
                  <span className="text-[8px] font-bold text-gray-400">{fiscalCarga?.unidadesVan ?? 0} un. na van</span>
                  {(fiscalCarga?.placaVan || fiscalCarga?.remessaAtiva?.placa) && (
                    <span className="text-[8px] font-black text-gray-600 bg-gray-100 border border-gray-200 rounded-md px-1.5 py-0.5 uppercase"><i className="fa-solid fa-van-shuttle mr-1"></i>{fiscalCarga?.remessaAtiva?.placa || fiscalCarga?.placaVan}</span>
                  )}
                </div>

                {/* BLOCO 237: a placa entra na NF-e/porte automaticamente do
                    cadastro do vendedor — sem placa cadastrada, avisa. */}
                {fiscalCarga && !fiscalCarga.placaVan && !fiscalCarga.remessaAtiva?.placa && (
                  <p className="text-[8.5px] font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded-xl p-2.5 leading-snug"><i className="fa-solid fa-van-shuttle mr-1"></i>Vendedor SEM placa no cadastro — a nota sai sem placa. Cadastre em Vendedores para ela entrar na NF-e, no Porte e no Requerimento.</p>
                )}

                {(fiscalCarga?.remessasJornada || []).length > 0 && (
                  <div className="rounded-xl bg-white border border-violet-100 p-2.5 space-y-1">
                    {(fiscalCarga?.remessasJornada || []).map((r, i) => {
                      // BLOCO 245: cada remessa mostra seu vencimento individual
                      // (14 dias da própria emissão) — mesma conta do banner
                      // (diasParaPrazo, floor com fração) para não divergir.
                      const resta = typeof r.diasParaPrazo === 'number' ? r.diasParaPrazo : 14 - (r.diasDecorridos ?? 0);
                      const venc = resta < 0;
                      return (
                        <p key={r.id} className="text-[8px] font-bold text-gray-500 leading-snug flex items-center gap-1.5 flex-wrap">
                          <span className="w-4 h-4 rounded-md bg-violet-100 text-violet-700 flex items-center justify-center text-[7px] font-black shrink-0">{i + 1}</span>
                          <span className="font-black text-gray-700">{r.nota_numero ? `NF ${r.nota_numero}` : r.focus_ref}</span>
                          <span>· {r.status} · {r.diasDecorridos ?? 0} dia(s) atrás{r.peso_kg ? ` · ${r.peso_kg} kg` : ''}</span>
                          <span className={`shrink-0 text-[7px] font-black uppercase rounded-md px-1.5 py-0.5 border ${venc ? 'bg-rose-50 border-rose-200 text-rose-700' : resta <= 3 ? 'bg-amber-50 border-amber-200 text-amber-700' : 'bg-emerald-50 border-emerald-100 text-emerald-700'}`}>
                            {venc ? `VENCIDA há ${-resta}d` : `devolve em ${resta}d`}
                          </span>
                        </p>
                      );
                    })}
                    {(fiscalCarga?.sobrouUnidades ?? 0) > 0 && (
                      <p className="text-[9px] font-black text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2 py-1.5 mt-1"><i className="fa-solid fa-boxes-stacked mr-1"></i>Sobrou {fiscalCarga?.sobrouUnidades} un. a devolver — o DEVOLVER consolida TODAS as remessas numa única NF-e 1949.</p>
                    )}
                    <p className="text-[7.5px] font-bold text-gray-400 leading-snug">Regime especial: devolução do remanescente em até 14 dias da emissão da remessa. Passou? DEVOLVA a carga (NF-e 1949) e gere NOVA remessa para o que seguir na van.</p>
                  </div>
                )}

                {/* BLOCO 245 — PRAZO DE DEVOLUÇÃO (14 dias): banner que avisa o
                    dono a devolver a tempo ou que já venceu (devolver + nova NF). */}
                {(() => {
                  const pz = fiscalCarga?.prazoDevolucao;
                  if (!pz) return null;
                  const fmtD = (iso: string) => { const d = new Date(iso); return isNaN(d.getTime()) ? '—' : d.toLocaleDateString('pt-BR'); };
                  if (pz.vencida) return (
                    <div className="rounded-xl border border-rose-300 bg-rose-50 p-3 space-y-1">
                      <p className="text-[10px] font-black text-rose-700 uppercase leading-snug"><i className="fa-solid fa-triangle-exclamation mr-1"></i>Prazo de devolução VENCIDO há {pz.diasVencida} dia(s)</p>
                      <p className="text-[8.5px] font-bold text-rose-700 leading-snug">Limite era {fmtD(pz.dataLimite)} (14 dias da NF mais antiga). DEVOLVA a carga hoje — a NF-e 1949 fecha o ciclo — e gere a NOVA remessa para o que seguir na van.</p>
                      <p className="text-[8px] font-bold text-rose-500 leading-snug">Circulando com remessa vencida, a carga fica irregular na fiscalização.</p>
                    </div>
                  );
                  if (pz.diasRestantes <= 3) return (
                    <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 space-y-1">
                      <p className="text-[10px] font-black text-amber-700 uppercase leading-snug"><i className="fa-solid fa-hourglass-half mr-1"></i>{pz.diasRestantes === 0 ? 'Último dia para devolver a carga' : `Faltam ${pz.diasRestantes} dia(s) para devolver`}</p>
                      <p className="text-[8.5px] font-bold text-amber-700 leading-snug">Devolução até {fmtD(pz.dataLimite)} (14 dias da NF mais antiga). Passou? devolva e gere a NOVA remessa da carga que seguir na van.</p>
                    </div>
                  );
                  return (
                    <p className="text-[8px] font-bold text-gray-500 bg-white border border-gray-100 rounded-xl px-2.5 py-2 leading-snug"><i className="fa-regular fa-calendar-check mr-1 text-emerald-600"></i>Devolução até <b>{fmtD(pz.dataLimite)}</b> ({pz.diasRestantes} dias) — 14 dias da NF mais antiga; depois disso devolve e gera nova remessa.</p>
                  );
                })()}

                <div className="grid grid-cols-2 gap-2">
                  {(() => {
                    // BLOCO 237: a remessa agora é por DELTA — habilita quando
                    // existe carga NOVA sem nota (ou reemissão após rejeição,
                    // pois a rejeitada não conta como cobertura).
                    const novoSemNota = fiscalCarga?.unidadesNovoSemNota ?? 0;
                    const temEmitindo = (fiscalCarga?.remessasJornada || []).some(r => r.status === 'EMITINDO');
                    const podeGerar = novoSemNota > 0 && !temEmitindo;
                    const label = temEmitindo ? 'Aguarde a nota processar' : podeGerar ? `Gerar Remessa NF-e (+${novoSemNota} un.)` : 'Toda a carga tem nota';
                    return (
                      <button onClick={gerarRemessaCarga} disabled={busyFiscal || fiscalLoading || !podeGerar}
                        className={`py-3.5 rounded-2xl text-[9px] font-black uppercase border-2 transition-all flex items-center justify-center gap-1.5 ${busyFiscal || !podeGerar ? 'bg-gray-100 text-gray-300 border-gray-100' : 'bg-violet-600 text-white border-violet-600 shadow-sm active:scale-95'}`}>
                        <i className={`fa-solid ${busyFiscal ? 'fa-spinner fa-spin' : 'fa-file-export'}`}></i>
                        {label}
                      </button>
                    );
                  })()}
                  <button onClick={imprimirPorteCarga} disabled={!fiscalCarga || (fiscalCarga?.unidadesVan ?? 0) === 0}
                    className="py-3.5 rounded-2xl text-[9px] font-black uppercase border-2 bg-white text-slate-700 border-gray-200 active:scale-95 flex items-center justify-center gap-1.5 disabled:text-gray-300">
                    <i className="fa-solid fa-file-lines"></i>Documento de Porte
                  </button>
                  <button onClick={imprimirRequerimentoAmbulante} disabled={!fiscalCarga}
                    className="py-3.5 rounded-2xl text-[9px] font-black uppercase border-2 bg-amber-50 text-amber-800 border-amber-200 active:scale-95 flex items-center justify-center gap-1.5 disabled:text-gray-300">
                    <i className="fa-solid fa-scale-balanced"></i>Requerimento Regime Especial
                  </button>
                  <button onClick={() => { setDevolveEdits({}); setShowDevolverCarga(true); }} disabled={busyFiscal || (fiscalCarga?.unidadesVan ?? 0) === 0}
                    className="py-3.5 rounded-2xl text-[9px] font-black uppercase bg-rose-600 text-white shadow-sm active:scale-95 flex items-center justify-center gap-2 disabled:bg-gray-100 disabled:text-gray-300">
                    <i className="fa-solid fa-rotate-left"></i>Devolver Carga
                  </button>
                </div>
                <p className="text-[8px] font-bold text-gray-400 leading-snug px-0.5">
                  Fluxo da jornada: carregar (Aplicar) → REMESSA 5949 das unidades novas → carregou mais? OUTRA remessa só com o acréscimo → vendas com NF-e 5102 (DANFE mini) → DEVOLVER em até 14 DIAS emite a 1949 do que não vendeu (referencia TODAS as remessas), devolve o estoque à casa e encerra a jornada — passou do prazo? devolve e gera nova remessa para seguir.
                </p>
              </div>

              <div className="grid gap-2 px-1">
                {props.products.filter(p => p.ativo).filter(p => {
                  // BLOCO 217: filtro sem modo — aparece o que tem saldo na
                  // CASA (estoque central) OU na van.
                  const noV = props.cargas.find(c => c.vendedorId === selectedVendedorId && c.produtoId === p.id)?.quantidade ?? 0;
                  const casaDisp = p.estoquePrincipal ?? 0;
                  return (casaDisp + noV) > 0;
                }).map(p => {
                  const atual = props.cargas.find(c => c.vendedorId === selectedVendedorId && c.produtoId === p.id)?.quantidade ?? 0;
                  const staged = stagingCarga[p.id] ?? atual;
                  // BLOCO 237: fila com a situação fiscal por produto — quanto
                  // da carga ATUAL já tem nota e quanto é novo sem nota.
                  const coberto = fiscalCarga?.coberturaRemessas?.find(c => c.produtoId === p.id)?.unidades ?? 0;
                  const novo = Math.max(0, atual - coberto);
                  return (
                    <div key={p.id} className="bg-white p-3 rounded-2xl border border-gray-100 shadow-sm flex items-center gap-3">
                      <div className="flex-1 min-w-0">
                        <h4 className="font-bold text-gray-800 text-[11px] uppercase break-words">{p.nome}</h4>
                        <p className="text-[9px] text-gray-400 font-bold mt-0.5">Estoque Central: {p.estoquePrincipal ?? 0} | Na van: {atual} | Na nota: {coberto}</p>
                        {novo > 0 && (
                          <span className="inline-block mt-1 text-[7.5px] font-black uppercase text-rose-700 bg-rose-50 border border-rose-200 rounded-md px-1.5 py-0.5"><i className="fa-solid fa-circle-exclamation mr-1"></i>+{novo} novo sem nota</span>
                        )}
                      </div>
                      <div className="flex items-center gap-1">
                        <button onClick={() => updateStaging(p.id, -1)} className="w-10 h-10 bg-orange-50 text-orange-600 rounded-lg flex items-center justify-center active:scale-90 border border-orange-100"><i className="fa-solid fa-minus text-[9px]"></i></button>
                        <input type="number" value={staged} onChange={e => handleStagingInputChange(p.id, e.target.value)} className="w-14 text-center py-2 bg-gray-50 border border-gray-100 rounded-xl text-xs font-black outline-none" />
                        <button onClick={() => updateStaging(p.id, 1)} className="w-10 h-10 bg-orange-50 text-orange-600 rounded-lg flex items-center justify-center active:scale-90 border border-orange-100"><i className="fa-solid fa-plus text-[9px]"></i></button>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="flex gap-2 px-1">
                <button onClick={() => setShowConfirmSync(true)} disabled={!hasCargaChanges} className={`flex-1 py-3 rounded-2xl text-[10px] font-black uppercase shadow-sm active:scale-95 ${hasCargaChanges ? 'bg-orange-600 text-white' : 'bg-gray-100 text-gray-300'}`}>
                  <i className="fa-solid fa-arrows-rotate mr-1"></i> Sincronizar
                </button>
                <button onClick={() => setShowConfirmApply(true)} className="flex-1 py-3 rounded-2xl text-[10px] font-black uppercase bg-blue-600 text-white shadow-sm active:scale-95">
                  <i className="fa-solid fa-bolt mr-1"></i> Aplicar Agora
                </button>
                <button onClick={handleZeroCarga} className="py-3 px-4 rounded-2xl text-[10px] font-black uppercase bg-rose-50 text-rose-600 shadow-sm active:scale-95 border border-rose-100">
                  <i className="fa-solid fa-xmark"></i>
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {activeTab === 'CLIENTES' && (
        <div className="space-y-4">
          <div className="px-2 flex justify-between items-center">
            <div className="flex items-center gap-2.5">
              <span className="w-9 h-9 rounded-xl bg-green-50 text-green-600 flex items-center justify-center shrink-0"><i className="fa-solid fa-users text-sm"></i></span>
              <h2 className="text-2xl font-black text-gray-800 tracking-tight">Clientes</h2>
            </div>
            <button onClick={() => handleOpenClient('NEW')} className="bg-green-600 text-white px-4 py-2 rounded-xl font-black text-xs uppercase shadow-md active:scale-95"><i className="fa-solid fa-user-plus mr-2"></i>Novo</button>
          </div>
          <div className="px-1 space-y-2">
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar cliente..." className="w-full p-4 bg-white border border-gray-100 rounded-2xl shadow-sm text-sm outline-none focus:ring-2 focus:ring-green-100" />
            <div className="flex flex-wrap bg-gray-100 p-1 rounded-2xl overflow-hidden gap-1">
              <button onClick={() => setRouteFilter('TODOS')} className={`flex-1 min-w-[60px] py-2 rounded-xl text-[9px] font-black uppercase transition-all ${routeFilter === 'TODOS' ? 'bg-white text-green-600 shadow-sm' : 'text-gray-400'}`}><IconeAba icon="fa-users">Todos</IconeAba></button>
              {availableRoutes.map(r => (
                <button key={r} onClick={() => setRouteFilter(r)} className={`flex-1 min-w-[60px] py-2 rounded-xl text-[9px] font-black uppercase transition-all whitespace-nowrap ${routeFilter === r ? 'bg-white text-green-600 shadow-sm' : 'text-gray-400'}`}><IconeAba icon="fa-route">{formatRouteName(r)}</IconeAba></button>
              ))}
            </div>
          </div>
          <div className="grid gap-3 px-1">
            {filteredClients.map(c => {
              const totalDivida = props.sales.filter(s => s.clientId === c.id && ehContaAReceber(s)).reduce((a, s) => a + saldoAberto(s), 0);
              return (
                // BLOCO 124: card a prova de estouro — nome/badges/telefone
                // quebram de linha (break-words) e NUNCA empurram a pagina de lado
                <div key={c.id} className={`bg-white p-4 rounded-3xl border border-gray-100 shadow-sm flex items-center gap-3 transition-all min-w-0 ${!c.ativo ? 'opacity-50' : ''}`}>
                  <div className="flex-1 min-w-0 cursor-pointer" onClick={() => setViewingClientHistory(c)}>
                    <h4 className="font-bold text-gray-800 text-[13px] leading-tight uppercase break-words">{c.nomeFantasia}</h4>
                    <div className="flex items-center gap-1.5 mt-1 flex-wrap min-w-0">
                      <span className="text-[10px] font-black text-green-600 bg-green-50 px-2 py-0.5 rounded-lg border border-green-100 uppercase shrink-0">{DIAS_SEMANA[c.diaRoteiro ?? 1]}</span>
                      <span className="text-[10px] font-black text-blue-600 bg-blue-50 px-2 py-0.5 rounded-lg border border-blue-100 uppercase shrink-0">{formatRouteName(c.rota)}</span>
                      {/* BLOCO 70B: selo do cliente ESPECIAL GB na lista */}
                      {c.clienteEspecialGb && <span className="text-[10px] font-black text-amber-700 bg-amber-50 px-2 py-0.5 rounded-lg border border-amber-200 uppercase shrink-0"><i className="fa-solid fa-star mr-1"></i>GB</span>}
                      {totalDivida > 0 && <span className="text-[10px] font-black text-rose-600 bg-rose-50 px-2 py-0.5 rounded-lg border border-rose-100 shrink-0">R$ {totalDivida.toFixed(2)}</span>}
                    </div>
                    {c.telefone && <p className="text-[9px] text-gray-400 font-semibold mt-1 break-words">{c.telefone}</p>}
                  </div>
                  <div className="flex gap-1.5 flex-shrink-0">
                    <button onClick={(e) => { e.stopPropagation(); handleOpenClient(c); }} className="w-10 h-10 bg-green-50 text-green-600 rounded-xl border border-green-100 flex items-center justify-center active:scale-90 shadow-sm" aria-label={`Editar ${c.nomeFantasia || 'cliente'}`}><i className="fa-solid fa-pencil-alt text-xs"></i></button>
                    <button onClick={(e) => { e.stopPropagation(); setConfirmDelete({ id: c.id, type: 'CLIENT', name: c.nomeFantasia || c.nome || 'Cliente' }); }} className="w-10 h-10 bg-rose-50 text-rose-600 rounded-xl border border-rose-100 flex items-center justify-center active:scale-90 shadow-sm" aria-label={`Excluir ${c.nomeFantasia || 'cliente'}`}><i className="fa-solid fa-trash-can text-xs"></i></button>
                  </div>
                </div>
              );
            })}
            {filteredClients.length === 0 && <p className="text-center py-8 text-gray-400 text-xs font-bold uppercase">Nenhum cliente encontrado</p>}
          </div>
        </div>
      )}

      {activeTab === 'COMISSOES' && (() => {
        // BLOCO 14 — contas na língua do dia a dia:
        // A PAGAR AGORA = comissão que o vendedor pode receber hoje (dinheiro entrou − despesas)
        // AGUARDANDO = comissão de vendas que o cliente AINDA NÃO pagou (a prazo/boleto/não cobrou)
        // BLOCO 118: David (R5) não tem comissão — sai da lista e dos totais (cadastro fica na aba Vendedores)
        const vendedoresComissao = props.users.filter(u => u.role === 'VENDEDOR' && !isDavidVendedor(u));
        const totalDisponivel = vendedoresComissao.reduce((a, v) => a + getVendedorStats(v.id).comissaoDisponivel, 0);
        const totalAPagar = vendedoresComissao.reduce((a, v) => a + getVendedorStats(v.id).comissaoAPagar, 0);
        const totalAguardando = props.commissions.filter(c => c.status === 'A_RECEBER').reduce((a, c) => a + (c.valor ?? 0), 0);
        const totalJaPago = props.payoutLogs.filter(l => l.aceitado !== false).reduce((a, l) => a + (l.valorPago ?? 0), 0);
        const totalAguardandoRecibo = props.payoutLogs.filter(l => l.aceitado === false).reduce((a, l) => a + (l.valorPago ?? 0), 0);
        return (
          <div className="space-y-4">
            <div className="px-2"><h2 className="text-2xl font-black text-gray-800 tracking-tight">Comissões</h2><p className="text-[10px] text-gray-400 font-bold uppercase mt-1">Admin LIBERA — vendedor confirma com o RECIBO no app dele</p></div>
            <div className="bg-blue-50 border border-blue-100 rounded-2xl p-4 mx-2">
              <p className="text-[9px] font-bold text-blue-700 leading-relaxed">
                <i className="fa-solid fa-circle-info mr-1"></i>
                <b>Disponível</b> = vendas com dinheiro já recebido (à vista na venda/aceite, ou a prazo quando o cliente pagou). <b>Aguardando</b> = a venda a prazo foi entregue, mas o cliente ainda não pagou. Despesas do vendedor descontam no "a pagar".
              </p>
            </div>
            <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-md mx-2">
              <div className="grid grid-cols-2 gap-3">
                <div className="text-center bg-emerald-50 p-4 rounded-2xl col-span-2"><p className="text-[9px] font-black text-emerald-500 uppercase mb-1">A Pagar Agora (todos os vendedores)</p><p className="text-xl sm:text-2xl font-black text-emerald-700 tabular-nums break-words">R$ {totalAPagar.toFixed(2)}</p><p className="text-[9px] font-bold text-emerald-500 uppercase mt-1">Comissão disponível: R$ {totalDisponivel.toFixed(2)} − despesas</p></div>
                <div className="text-center bg-amber-50 p-4 rounded-2xl"><p className="text-[9px] font-black text-amber-500 uppercase mb-1">Aguardando Dinheiro</p><p className="text-base sm:text-lg font-black text-amber-700 tabular-nums break-words">R$ {totalAguardando.toFixed(2)}</p></div>
                <div className="text-center bg-blue-50 p-4 rounded-2xl"><p className="text-[9px] font-black text-blue-500 uppercase mb-1">Pago (recibo ok)</p><p className="text-base sm:text-lg font-black text-blue-700 tabular-nums break-words">R$ {totalJaPago.toFixed(2)}</p>{totalAguardandoRecibo > 0 && <p className="text-[9px] font-black text-amber-500 uppercase mt-1">+ R$ {totalAguardandoRecibo.toFixed(2)} aguardando recibo</p>}</div>
              </div>
            </div>

            <div className="px-1"><h3 className="font-black text-gray-800 uppercase text-xs tracking-wider px-1 mb-3"><i className="fa-solid fa-coins text-amber-500 mr-2"></i>Comissão por Vendedor</h3>
              <div className="grid gap-3">
                {vendedoresComissao.map(v => {
                  const stats = getVendedorStats(v.id);
                  const vComms = props.commissions.filter(c => c.vendedorId === v.id).sort((a, b) => new Date(b.dataGeracao).getTime() - new Date(a.dataGeracao).getTime());
                  const detalheAberto = caixaDetalhe === v.id;
                  return (
                    <div key={v.id} className="bg-white rounded-3xl p-4 border border-gray-100 shadow-sm">
                      <div className="flex items-center justify-between mb-3">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 bg-gray-100 rounded-xl overflow-hidden flex items-center justify-center flex-shrink-0">{v.foto ? <img src={v.foto} className="w-full h-full object-cover" /> : <i className="fa-solid fa-user text-gray-400"></i>}</div>
                          <div><h4 className="font-bold text-gray-800 text-[11px] uppercase">{v.nome}</h4><p className="text-[9px] text-gray-400 font-bold uppercase">Vendas hoje: R$ {stats.vendasHoje.toFixed(2)}</p></div>
                        </div>
                        <button onClick={() => handleOpenPayout(v)} disabled={stats.comissaoAPagar <= 0} className={`px-4 py-2 rounded-xl text-[9px] font-black uppercase active:scale-95 shadow-sm ${stats.comissaoAPagar > 0 ? 'bg-emerald-600 text-white' : 'bg-gray-100 text-gray-300'}`}>
                          <i className="fa-solid fa-hand-holding-dollar mr-1"></i>Liberar
                        </button>
                      </div>
                      <div className="bg-emerald-50 rounded-2xl p-3 flex items-center justify-between mb-2">
                        <div><p className="text-[9px] font-black text-emerald-500 uppercase">A pagar agora</p><p className="text-[9px] font-bold text-emerald-400 uppercase">Disponível R$ {stats.comissaoDisponivel.toFixed(2)}{stats.totalDespesas > 0 ? ` − despesas R$ ${stats.totalDespesas.toFixed(2)}` : ''}</p></div>
                        <p className="text-lg sm:text-xl font-black text-emerald-700 tabular-nums break-words">R$ {stats.comissaoAPagar.toFixed(2)}</p>
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        <div className="text-center bg-amber-50 p-2 rounded-xl"><p className="text-[9px] font-black text-amber-500 uppercase">Aguardando</p><p className="text-[11px] font-black text-amber-700 break-all tabular-nums">R$ {stats.comissaoAReceber.toFixed(2)}</p></div>
                        <div className="text-center bg-blue-50 p-2 rounded-xl"><p className="text-[9px] font-black text-blue-500 uppercase">Gerada hoje</p><p className="text-[11px] font-black text-blue-700 break-all tabular-nums">R$ {stats.comissaoGerada.toFixed(2)}</p></div>
                        <div className="text-center bg-gray-50 p-2 rounded-xl"><p className="text-[9px] font-black text-gray-400 uppercase">Pago (recibo)</p><p className="text-[11px] font-black text-gray-600 break-all tabular-nums">R$ {stats.totalPago.toFixed(2)}</p></div>
                      </div>
                      {stats.liberadoAguardando > 0 && (
                        <div className="bg-amber-50 border border-amber-100 rounded-xl px-3 py-2 mt-2 flex items-center justify-between">
                          <p className="text-[8px] font-black text-amber-600 uppercase"><i className="fa-solid fa-clock mr-1"></i>Aguardando recibo do vendedor</p>
                          <p className="text-[11px] font-black text-amber-700">R$ {stats.liberadoAguardando.toFixed(2)}</p>
                        </div>
                      )}
                      <button onClick={() => setCaixaDetalhe(detalheAberto ? null : v.id)} className="w-full mt-2 py-2 text-[9px] font-black text-gray-400 uppercase active:scale-95 transition-transform">
                        <i className={`fa-solid ${detalheAberto ? 'fa-chevron-up' : 'fa-chevron-down'} mr-1`}></i>{detalheAberto ? 'Esconder' : 'Ver de onde vem'} ({vComms.length} comissões)
                      </button>
                      {detalheAberto && (
                        <div className="mt-1 border-t border-gray-50 pt-2 space-y-1.5 max-h-72 overflow-y-auto">
                          {vComms.length === 0 && <p className="text-[9px] text-gray-300 font-bold uppercase text-center py-3">Nenhuma comissão ainda</p>}
                          {vComms.map(c => {
                            const saldo = Math.max(0, (c.valor ?? 0) - (c.valorPago ?? 0));
                            const chip = c.status === 'DISPONIVEL' ? 'bg-emerald-50 text-emerald-600' : c.status === 'A_RECEBER' ? 'bg-amber-50 text-amber-600' : 'bg-gray-100 text-gray-400';
                            const lbl = c.status === 'DISPONIVEL' ? 'Disponível' : c.status === 'A_RECEBER' ? 'Aguardando pagamento da venda' : 'Paga';
                            return (
                              <div key={c.id} className="flex items-center justify-between bg-gray-50 rounded-xl px-3 py-2">
                                <div>
                                  <p className="text-[9px] font-black text-gray-600 uppercase">{new Date(c.dataGeracao).toLocaleDateString('pt-BR')} · venda R$ {(c.valorBase ?? 0).toFixed(2)}</p>
                                  <span className={`text-[8px] font-black uppercase px-1.5 py-0.5 rounded-md ${chip}`}>{lbl}</span>
                                </div>
                                <div className="text-right">
                                  <p className="text-[11px] font-black text-gray-700">R$ {(c.valor ?? 0).toFixed(2)}</p>
                                  {c.status === 'DISPONIVEL' && saldo < (c.valor ?? 0) && <p className="text-[8px] font-bold text-gray-400 uppercase">saldo R$ {saldo.toFixed(2)}</p>}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="px-1 pt-2">
              <h3 className="font-black text-gray-800 uppercase text-xs tracking-wider px-1 mb-3"><i className="fa-solid fa-receipt text-emerald-500 mr-2"></i>Historico de Repasses</h3>
              <div className="bg-white rounded-3xl border border-gray-100 shadow-sm divide-y divide-gray-50 overflow-hidden">
                {props.payoutLogs.length === 0 && (
                  <div className="text-center py-8 opacity-30 text-[9px] uppercase font-bold tracking-widest">Nenhum repasse registrado.</div>
                )}
                {props.payoutLogs.sort((a, b) => new Date(b.dataPagamento).getTime() - new Date(a.dataPagamento).getTime()).slice(0, 30).map(p => {
                  const vendedor = props.users.find(u => u.id === p.vendedorId);
                  return (
                    <div key={p.id} className="p-4 flex justify-between items-center">
                      <div className="flex items-center gap-3">
                        <div className="w-9 h-9 bg-emerald-50 rounded-xl flex items-center justify-center"><i className="fa-solid fa-circle-check text-emerald-500 text-sm"></i></div>
                        <div>
                          <p className="text-[11px] font-black uppercase text-gray-700">{vendedor?.nome || 'Vendedor'} - {p.tipo === 'TOTAL' ? 'Pagamento Integral' : 'Repasse Parcial'}</p>
                          <p className="text-[9px] text-gray-400 font-semibold mt-0.5">{new Date(p.dataPagamento).toLocaleDateString()} {new Date(p.dataPagamento).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})}</p>
                        </div>
                      </div>
                      <p className="text-sm font-black text-emerald-600">R$ {p.valorPago.toFixed(2)}</p>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        );
      })()}

      {/* BLOCO 254: CAIXA UNIFICADO — única tela de caixa do app (admin abre o
          caixa de qualquer vendedor pelo filtro, incluído o David; por período
          o admin fecha, gera o recibo de entrega e zera). Regra: somente
          pronta entrega, à vista recebido na hora, dinheiro e pix. */}
      {activeTab === 'CAIXA_VENDEDOR' && <CaixaVendedorView user={props.adminUser} showToast={showToast} />}

      {activeTab === 'VENDEDORES' && (
        <div className="space-y-4">
          <div className="px-2"><h2 className="text-2xl font-black text-gray-800 tracking-tight">Gestão de Usuários</h2><p className="text-[10px] text-gray-400 font-semibold mt-1">Admin gerencia TODOS: vendedores, entregador e secretário (PIN, dados, acesso).</p></div>
          <div className="flex justify-end px-1"><button onClick={() => handleOpenUserModal('NEW')} className="bg-blue-600 text-white px-4 py-2 rounded-xl font-black text-xs uppercase shadow-md active:scale-95"><i className="fa-solid fa-user-plus mr-2"></i>Novo Usuário</button></div>
          <div className="grid gap-3 px-1">
            {props.users.map(u => (
              <div key={u.id} className={`bg-white p-4 rounded-3xl border shadow-sm flex flex-wrap items-center justify-between gap-2 ${u.ativo === false ? 'border-gray-100 opacity-75' : 'border-gray-100'}`}>
                <div className="flex items-center gap-3 min-w-0"><div className="w-12 h-12 bg-gray-100 rounded-2xl overflow-hidden flex items-center justify-center shrink-0">{u.foto ? <img src={u.foto} className="w-full h-full object-cover" /> : <i className="fa-solid fa-user text-gray-400 text-xl"></i>}</div><div className="min-w-0"><h4 className="font-bold text-gray-800 text-sm uppercase break-words">{u.nome}</h4><p className="text-[10px] text-gray-400 font-semibold uppercase mt-0.5 break-words">{u.telefone || 'Sem Telefone'}</p><span className={`text-[9px] font-black px-1.5 py-0.5 rounded uppercase ${u.role === 'ADMIN' ? 'bg-orange-100 text-orange-600' : u.role === 'ENTREGADOR' ? 'bg-emerald-100 text-emerald-600' : u.role === 'SECRETARIO' ? 'bg-slate-200 text-slate-600' : 'bg-blue-100 text-blue-600'}`}>{u.role === 'VENDEDOR' ? formatRouteName(u.rota) : u.role}</span></div></div>
                {/* BLOCO 99 (regra do dono): LIGA/DESLIGA no menu usuário —
                    desligado, o card do usuário na TELA INICIAL fica travado */}
                <div className="flex gap-2 shrink-0">
                  <button onClick={() => handleToggleUserAtivo(u)} title="Liga/desliga o card deste usuário na tela inicial (login)"
                    className={`h-10 px-3 rounded-2xl text-[8px] font-black uppercase flex items-center gap-1.5 active:scale-95 transition-all border ${u.ativo !== false ? 'bg-emerald-50 text-emerald-600 border-emerald-100' : 'bg-gray-100 text-gray-400 border-gray-200'}`}>
                    <i className={`fa-solid ${u.ativo !== false ? 'fa-toggle-on text-emerald-500' : 'fa-toggle-off'}`}></i>
                    <span>{u.ativo !== false ? 'Ligado' : 'Desligado'}</span>
                  </button>
                  {u.role === 'VENDEDOR' && <button onClick={() => handleViewLocation(u.id, u.nome)} disabled={locationLoading === u.id} className="w-10 h-10 bg-emerald-50 text-emerald-600 rounded-2xl flex items-center justify-center active:scale-95"><i className={`fa-solid ${locationLoading === u.id ? 'fa-spinner fa-spin' : 'fa-location-dot'} text-xs`}></i></button>}
                  <button onClick={() => handleOpenUserModal(u)} className="w-10 h-10 bg-blue-50 text-blue-600 rounded-2xl flex items-center justify-center active:scale-95"><i className="fa-solid fa-pencil-alt text-xs"></i></button>
                  <button onClick={() => setConfirmDelete({ id: u.id, type: 'USER', name: u.nome })} className="bg-rose-50 text-rose-600 w-10 h-10 rounded-2xl border border-rose-100 flex items-center justify-center active:scale-90 transition-all shadow-sm"><i className="fa-solid fa-trash-can text-sm"></i></button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {activeTab === 'HISTORY' && (
        <div className="space-y-6 py-4">
          <div className="px-2 flex items-center gap-2.5"><span className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0"><i className="fa-solid fa-receipt text-sm"></i></span><h2 className="text-2xl font-black text-gray-800 tracking-tight">Vendas Realizadas</h2></div>
          <div className="flex bg-gray-100 p-1 rounded-2xl mx-2 shadow-inner">{(['HOJE', 'SEMANA', 'MES', 'GERAL'] as const).map(p => (<button key={p} onClick={() => setFiltroPeriodo(p)} className={`flex-1 py-3 rounded-xl text-[9px] font-black uppercase transition-all flex items-center justify-center gap-1 ${filtroPeriodo === p ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-400'}`}><i className={`fa-solid ${PERIODO_ICON[p]} text-[8px] opacity-70`}></i>{p}</button>))}</div>
          <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-md flex flex-col gap-4 mx-2">
             <div className="flex justify-between items-center gap-2 min-w-0 border-b border-gray-100 pb-3"><span className="text-xs font-black text-gray-400 uppercase shrink-0">Total Geral</span><span className="text-xl sm:text-2xl font-black text-gray-900 tabular-nums break-words text-right">R$ {historySummary.total.toFixed(2)}</span></div>
             <div className="grid grid-cols-3 gap-3">
                <div className="text-center bg-emerald-50 p-2 px-1 rounded-xl min-w-0"><p className="text-[9px] font-black text-emerald-600 uppercase mb-1">Dinheiro</p><p className="text-[11px] sm:text-sm font-black text-emerald-700 tabular-nums break-words">R$ {historySummary.dinheiro.toFixed(2)}</p></div>
                <div className="text-center bg-blue-50 p-2 px-1 rounded-xl min-w-0"><p className="text-[9px] font-black text-blue-600 uppercase mb-1">Pix</p><p className="text-[11px] sm:text-sm font-black text-[#1E3A5F] tabular-nums break-words">R$ {historySummary.pix.toFixed(2)}</p></div>
                <div className="text-center bg-orange-50 p-2 px-1 rounded-xl min-w-0"><p className="text-[9px] font-black text-orange-600 uppercase mb-1">A Receber</p><p className="text-[11px] sm:text-sm font-black text-orange-700 tabular-nums break-words">R$ {historySummary.prazo.toFixed(2)}</p></div>
             </div>
          </div>
          <div className="grid gap-3 px-1">
            {filteredHistory.map(s => {
              // BLOCO 142: prazo SEFAZ da nota desta venda (null = sem nota cancelável)
              const pz = prazoCancelSale(s);
              return (
              <div key={s.id} role="button" tabIndex={0} onClick={() => setSelectedSale(s)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelectedSale(s); } }} className="bg-white p-4 rounded-3xl border border-gray-100 shadow-sm flex flex-col text-left transition-all hover:border-blue-200 cursor-pointer outline-none focus:ring-2 focus:ring-blue-100">
                <div className="flex justify-between items-start mb-2"><span className="text-[9px] font-black text-gray-400 uppercase">{s.data.toLocaleDateString()} {s.data.toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})}</span><span className="flex items-center gap-1.5">
                  {/* BLOCO 109 (regra do dono): situacao fiscal VISIVEL na lista —
                      o admin ve de cara qual venda ainda falta emitir nota (clique
                      abre o cupom com o PASSO 2: emitir NF-e/NFC-e, boleto, Pix). */}
                  {/* BLOCO 135: documento certo no badge — NFC quando é NFC-e, NF-e quando é NF-e, com o número */}
                  {s.notaStatus === 'AUTORIZADA' && <span className="text-[9px] font-black px-1.5 py-0.5 rounded uppercase bg-emerald-50 text-emerald-600" title="Nota autorizada">{rotuloDocumentoNota(s.notaTipo)} {s.notaNumero || '✓'}</span>}
                  {s.notaStatus === 'REJEITADA' && <span className="text-[9px] font-black px-1.5 py-0.5 rounded uppercase bg-rose-50 text-rose-600" title="Nota rejeitada — toque para reemitir">{rotuloDocumentoNota(s.notaTipo)} ✗</span>}
                  {s.notaStatus === 'EMITINDO' && <span className="text-[9px] font-black px-1.5 py-0.5 rounded uppercase bg-amber-50 text-amber-600" title="Nota processando na SEFAZ">{rotuloDocumentoNota(s.notaTipo)}…</span>}
                  <span className={`text-[9px] font-black px-2 py-0.5 rounded uppercase ${s.statusPagamento === 'PAGO' ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600'}`}>{s.statusPagamento === 'PAGO' ? 'RECEBIDA' : 'EM ABERTO'}</span></span></div>
                <div className="flex justify-between items-end gap-2 min-w-0"><div className="min-w-0"><h4 className="font-bold text-gray-800 text-sm leading-tight break-words">{nomeClienteDe(s.clientId)}</h4><p className="text-[10px] text-gray-400 font-bold uppercase mt-1 break-words">Vend: {props.users.find(u => u.id === s.vendedorId)?.nome ?? 'Desc.'}</p></div><p className="text-sm font-black text-gray-800 tabular-nums whitespace-nowrap shrink-0">R$ {s.valorTotal.toFixed(2)}</p></div>
                {/* BLOCO 142: CANCELAR NOTA — só DENTRO do prazo SEFAZ;
                    venceu = o botão SOME do card (regra pedida pelo dono) */}
                {pz && (
                  <div className="mt-3 pt-3 border-t border-gray-100 flex items-center justify-between gap-2">
                    <span className="text-[8px] font-bold text-gray-400 uppercase leading-tight min-w-0">
                      {pz.expirado ? (
                        <><i className="fa-solid fa-clock mr-1 text-gray-300"></i>Prazo de cancelamento SEFAZ vencido</>
                      ) : (
                        <><i className="fa-solid fa-stopwatch mr-1 text-amber-500"></i>Restam <b className="text-amber-600">{pz.textoRestante}</b> p/ cancelar a {rotuloDocumentoNota(s.notaTipo)}</>
                      )}
                    </span>
                    <button onClick={e => { e.stopPropagation(); abrirCancelNota(s); }} disabled={pz.expirado}
                      className="h-9 px-3 rounded-xl bg-rose-50 text-rose-600 border border-rose-100 text-[9px] font-black uppercase flex items-center gap-1.5 active:scale-95 transition-transform disabled:opacity-50 disabled:bg-gray-50 disabled:text-gray-400 disabled:border-gray-100 shrink-0"
                      title={pz.expirado ? 'Prazo SEFAZ vencido' : `Cancelar ${rotuloDocumentoNota(s.notaTipo)} na SEFAZ`}>
                      <i className="fa-solid fa-ban text-[10px]"></i> {pz.expirado ? 'Prazo vencido' : 'Cancelar nota'}
                    </button>
                  </div>
                )}
              </div>
              );
            })}
          </div>
        </div>
      )}

      {activeTab === 'ROTEIRO' && (
        <div className="space-y-4">
          <div className="px-2 flex items-center gap-2.5"><span className="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0"><i className="fa-solid fa-calendar-days text-sm"></i></span><h2 className="text-2xl font-black text-gray-800 tracking-tight">Roteiro Semanal</h2></div>
          {/* BLOCO 12: abas de dia funcionais — mostra SOMENTE o dia selecionado */}
          <div className="flex flex-wrap bg-gray-100 p-1 rounded-2xl mx-1 shadow-inner overflow-hidden gap-1">
            {DIAS_SEMANA.slice(1).map((dia, i) => {
              const d = i + 1;
              const qtdDia = props.clients.filter(c => (c.diaRoteiro ?? 1) === d && c.ativo && (routeFilter === 'TODOS' || c.rota === routeFilter)).length;
              const isToday = new Date().getDay() === d;
              return (
                <button key={d} onClick={() => setRoteiroDia(d)} className={`flex-1 min-w-[52px] px-1 py-2 rounded-xl text-[9px] font-black uppercase transition-all whitespace-nowrap flex items-center justify-center gap-0.5 ${roteiroDia === d ? 'bg-white text-indigo-600 shadow-sm' : 'text-gray-400'}`}>
                  <i className={`fa-solid ${isToday ? 'fa-location-dot text-amber-500' : 'fa-calendar-day text-[7px] opacity-60'} mr-0.5`}></i>{dia.slice(0, 3)}
                  <span className={`block text-[8px] ${roteiroDia === d ? 'text-indigo-400' : 'text-gray-300'}`}>{qtdDia} cli</span>
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap bg-gray-100 p-1 rounded-2xl mx-1 overflow-hidden gap-1">
            <button onClick={() => setRouteFilter('TODOS')} className={`flex-1 min-w-[60px] py-2 rounded-xl text-[9px] font-black uppercase transition-all ${routeFilter === 'TODOS' ? 'bg-white text-indigo-600 shadow-sm' : 'text-gray-400'}`}><IconeAba icon="fa-users">Todos</IconeAba></button>
            {availableRoutes.map(r => (
              <button key={r} onClick={() => setRouteFilter(r)} className={`flex-1 min-w-[60px] py-2 rounded-xl text-[9px] font-black uppercase transition-all whitespace-nowrap ${routeFilter === r ? 'bg-white text-indigo-600 shadow-sm' : 'text-gray-400'}`}><IconeAba icon="fa-route">{formatRouteName(r)}</IconeAba></button>
            ))}
          </div>
          <div className="space-y-2 px-1">
            {(() => {
              const dia = roteiroDia;
              const clientsDia = props.clients.filter(c => {
                const matchDia = (c.diaRoteiro ?? 1) === dia && c.ativo;
                const matchRoute = routeFilter === 'TODOS' || c.rota === routeFilter;
                return matchDia && matchRoute;
              }).sort((a, b) => {
                const idxA = props.clientOrder.indexOf(a.id) >= 0 ? props.clientOrder.indexOf(a.id) : (a.ordem || 999);
                const idxB = props.clientOrder.indexOf(b.id) >= 0 ? props.clientOrder.indexOf(b.id) : (b.ordem || 999);
                return idxA - idxB;
              });
              const totalDividaDia = clientsDia.reduce((a, c) => a + props.sales.filter(s => s.clientId === c.id && ehContaAReceber(s)).reduce((x, s) => x + saldoAberto(s), 0), 0);
              return (
                <div className="space-y-2">
                  <div className="flex items-center gap-2 px-1 pt-2">
                    <div className="w-8 h-8 bg-indigo-600 text-white rounded-xl flex items-center justify-center text-[10px] font-black">{dia}</div>
                    <span className="font-black text-gray-800 text-xs uppercase">{DIAS_SEMANA[dia]} — {clientsDia.length} cliente{clientsDia.length === 1 ? '' : 's'}</span>
                    {totalDividaDia > 0 && <span className="text-[9px] font-black text-rose-600 bg-rose-50 border border-rose-100 px-2 py-0.5 rounded-lg ml-auto uppercase">A receber: R$ {totalDividaDia.toFixed(2)}</span>}
                  </div>
                  {clientsDia.map((c, idx) => {
                    const totalDivida = props.sales.filter(s => s.clientId === c.id && ehContaAReceber(s)).reduce((a, s) => a + saldoAberto(s), 0);
                    return (
                      <div key={c.id} className="bg-white p-3 rounded-2xl border border-gray-100 shadow-sm flex items-center gap-3">
                        <div className="flex flex-col gap-0.5 flex-shrink-0">
                          <button onClick={() => moveClient(c.id, 'UP')} disabled={idx === 0} className="w-10 h-10 bg-gray-50 text-gray-400 rounded-md flex items-center justify-center active:scale-90 border border-gray-100 disabled:opacity-30"><i className="fa-solid fa-chevron-up text-[9px]"></i></button>
                          <button onClick={() => moveClient(c.id, 'DOWN')} disabled={idx === clientsDia.length - 1} className="w-10 h-10 bg-gray-50 text-gray-400 rounded-md flex items-center justify-center active:scale-90 border border-gray-100 disabled:opacity-30"><i className="fa-solid fa-chevron-down text-[9px]"></i></button>
                        </div>
                        <div className="flex-1 min-w-0">
                          <h4 className="font-bold text-gray-800 text-[11px] uppercase break-words">{c.nomeFantasia}</h4>
                          <div className="flex items-center gap-2 mt-0.5">
                            <span className="text-[8px] font-bold text-gray-400 break-words">{c.endereco || 'Sem endereco'}</span>
                            {totalDivida > 0 && <span className="text-[9px] font-black text-rose-600 bg-rose-50 px-1.5 py-0.5 rounded flex-shrink-0 tabular-nums">R$ {totalDivida.toFixed(2)}</span>}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 flex-shrink-0">
                          {c.pinLocalizacao && <a href={`https://www.google.com/maps/dir/?api=1&destination=${c.pinLocalizacao}`} target="_blank" rel="noopener noreferrer" className="w-8 h-8 bg-emerald-50 text-emerald-600 rounded-lg flex items-center justify-center active:scale-90 border border-emerald-100"><i className="fa-solid fa-diamond-turn-right text-[9px]"></i></a>}
                          <button onClick={() => handleOpenClient(c)} className="w-8 h-8 bg-indigo-50 text-indigo-600 rounded-lg flex items-center justify-center active:scale-90 border border-indigo-100"><i className="fa-solid fa-pencil text-[8px]"></i></button>
                        </div>
                      </div>
                    );
                  })}
                  {clientsDia.length === 0 && <p className="text-center py-8 text-gray-400 text-xs font-bold uppercase">Nenhum cliente ativo em {DIAS_SEMANA[dia]}</p>}
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {activeTab === 'REPORTS' && (
        <div className="space-y-4">
          <header className="px-1 flex justify-between items-center">
            <div className="flex items-center gap-2.5">
              <span className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0"><i className="fa-solid fa-chart-line text-sm"></i></span>
              <h2 className="text-2xl font-black text-gray-800 tracking-tight">Relatorios</h2>
            </div>
          </header>
          
          <div className="flex flex-wrap bg-gray-100 p-1 rounded-2xl mx-1 shadow-inner overflow-hidden gap-1">
            {(['RESUMO', 'TOP_PRODUTOS', 'PRODUTOS_RENTAVEIS', 'TOP_CLIENTES', 'CATEGORIAS', 'VENDEDORES', 'DIVIDAS'] as const).map(r => (
              <button key={r} onClick={() => setReportFilter(r as any)} className={`flex-1 py-2.5 rounded-xl text-[9px] font-black uppercase transition-all whitespace-nowrap flex items-center justify-center gap-1 ${reportFilter === r ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-400'}`}><i className={`fa-solid ${REPORT_ICON[r]} text-[8px] opacity-70`}></i>{r === 'TOP_PRODUTOS' ? 'Top Produtos' : r === 'PRODUTOS_RENTAVEIS' ? 'Rentaveis' : r === 'TOP_CLIENTES' ? 'Top Clientes' : r === 'VENDEDORES' ? 'Vendedores' : r === 'CATEGORIAS' ? 'Categorias' : r === 'DIVIDAS' ? 'Dividas' : 'Resumo'}</button>
            ))}
          </div>

          {reportFilter !== 'DIVIDAS' && (
            <div className="flex bg-gray-100 p-1 rounded-2xl mx-1 shadow-inner">{(['HOJE', 'SEMANA', 'MES', 'GERAL'] as const).map(p => (<button key={p} onClick={() => setReportPeriodo(p)} className={`flex-1 py-2.5 rounded-xl text-[9px] font-black uppercase transition-all flex items-center justify-center gap-1 ${reportPeriodo === p ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-400'}`}><i className={`fa-solid ${PERIODO_ICON[p]} text-[8px] opacity-70`}></i>{p}</button>))}</div>
          )}

          {(() => {
            const salesInPeriod = reportFilter === 'DIVIDAS' ? props.sales : props.sales.filter(s => filterByPeriod(s.data, reportPeriodo));
            const sumV = (arr: any[]) => arr.reduce((a, s) => a + (s.valorTotal || 0), 0);
            const weekAgoDate = new Date(); weekAgoDate.setDate(weekAgoDate.getDate() - 7);
            const monthAgoDate = new Date(); monthAgoDate.setDate(monthAgoDate.getDate() - 30);
            const vendasHoje = props.sales.filter(s => s.data && new Date(s.data) >= new Date(new Date().toDateString()));
            const vendasSemana = props.sales.filter(s => s.data && new Date(s.data) >= weekAgoDate);
            const vendasMes = props.sales.filter(s => s.data && new Date(s.data) >= monthAgoDate);
            const recebidoMes = props.payoutLogs.filter(p => p.dataPagamento && new Date(p.dataPagamento) >= monthAgoDate).reduce((a, p) => a + (p.valorPago || 0), 0);
            const ticketMedio = salesInPeriod.length > 0 ? sumV(salesInPeriod) / salesInPeriod.length : 0;

            return (<>
            {reportFilter === 'RESUMO' && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div className="bg-white p-4 rounded-2xl border border-gray-100 shadow-sm"><p className="text-[9px] font-black text-gray-400 uppercase">Vendas no Periodo</p><p className="text-base sm:text-xl font-black text-gray-800 mt-1 tabular-nums break-words">R$ {sumV(salesInPeriod).toFixed(2)}</p><p className="text-[9px] text-gray-400 font-bold">{salesInPeriod.length} pedidos</p></div>
                  <div className="bg-blue-50 p-4 rounded-2xl border border-blue-100 shadow-sm"><p className="text-[9px] font-black text-blue-400 uppercase">Ticket Medio</p><p className="text-base sm:text-xl font-black text-blue-700 mt-1 tabular-nums break-words">R$ {ticketMedio.toFixed(2)}</p></div>
                  <div className="bg-emerald-50 p-4 rounded-2xl border border-emerald-100 shadow-sm"><p className="text-[9px] font-black text-emerald-400 uppercase">Recebido (Comissoes)</p><p className="text-base sm:text-xl font-black text-emerald-700 mt-1 tabular-nums break-words">R$ {recebidoMes.toFixed(2)}</p></div>
                  <div className="bg-amber-50 p-4 rounded-2xl border border-amber-100 shadow-sm"><p className="text-[9px] font-black text-amber-400 uppercase">A Receber Total</p><p className="text-base sm:text-xl font-black text-amber-700 mt-1 tabular-nums break-words">R$ {props.sales.filter(s => s.statusPagamento === 'PENDENTE').reduce((a, s) => a + ((s.valorTotal || 0) - (s.valorPago || 0)), 0).toFixed(2)}</p></div>
                  <div className="bg-rose-50 p-4 rounded-2xl border border-rose-100 shadow-sm"><p className="text-[9px] font-black text-rose-400 uppercase">Vencidas</p><p className="text-base sm:text-xl font-black text-rose-700 mt-1 tabular-nums break-words">R$ {props.sales.filter(s => s.statusPagamento === 'PENDENTE' && s.dataVencimento && new Date(s.dataVencimento) <= new Date()).reduce((a, s) => a + ((s.valorTotal || 0) - (s.valorPago || 0)), 0).toFixed(2)}</p></div>
                  <div className="bg-purple-50 p-4 rounded-2xl border border-purple-100 shadow-sm"><p className="text-[9px] font-black text-purple-400 uppercase">Vendas Hoje</p><p className="text-base sm:text-xl font-black text-purple-700 mt-1 tabular-nums break-words">R$ {sumV(vendasHoje).toFixed(2)}</p><p className="text-[9px] text-purple-400 font-bold">{vendasHoje.length} pedidos</p></div>
                </div>
              </div>
            )}

            {reportFilter === 'TOP_PRODUTOS' && (() => {
              const prodMap = new Map<string, { nome: string; qtd: number; valor: number }>();
              salesInPeriod.forEach(s => { (s.itens || []).forEach((i: any) => {
                  const ex = prodMap.get(i.produtoId) || { nome: props.products.find(p => p.id === i.produtoId)?.nome || '?', qtd: 0, valor: 0 };
                  prodMap.set(i.produtoId, { nome: ex.nome, qtd: ex.qtd + (i.quantidade || 0), valor: ex.valor + (i.quantidade || 0) * (i.precoVenda || 0) });
                }); });
              const ranked = [...prodMap.values()].sort((a, b) => b.qtd - a.qtd).slice(0, 15);
              const maxQtd = ranked.length > 0 ? ranked[0].qtd : 1;
              return (
                <div className="space-y-2">
                  <div className="bg-blue-50 p-3 rounded-2xl border border-blue-100 flex justify-between items-center"><p className="text-[10px] font-black text-blue-600 uppercase">Total em Faturamento</p><p className="text-sm font-black text-blue-800">R$ {[...prodMap.values()].reduce((a,p) => a + p.valor, 0).toFixed(2)}</p></div>
                  {ranked.map((p, i) => (
                    <div key={i} className="bg-white p-3 rounded-2xl border border-gray-100 shadow-sm">
                      <div className="flex justify-between items-center mb-2"><span className="font-bold text-xs text-gray-800 uppercase">{i + 1}. {p.nome}</span><span className="text-xs font-black text-blue-600">{p.qtd} un</span></div>
                      <div className="w-full bg-gray-100 rounded-full h-2"><div className="bg-blue-500 h-2 rounded-full transition-all" style={{ width: `${(p.qtd / maxQtd) * 100}%` }}></div></div>
                      <p className="text-[9px] text-gray-400 font-bold mt-1">R$ {p.valor.toFixed(2)} em faturamento</p>
                    </div>
                  ))}
                  {ranked.length === 0 && <p className="text-center text-gray-400 text-xs font-bold py-8">Nenhuma venda no periodo</p>}
                </div>
              );
            })()}

            {reportFilter === 'TOP_CLIENTES' && (() => {
              const cliMap = new Map<string, { nome: string; qtd: number; valor: number }>();
              salesInPeriod.forEach(s => {
                const ex = cliMap.get(s.clientId) || { nome: props.clients.find(c => c.id === s.clientId)?.nomeFantasia || '?', qtd: 0, valor: 0 };
                cliMap.set(s.clientId, { nome: ex.nome, qtd: ex.qtd + 1, valor: ex.valor + (s.valorTotal || 0) });
              });
              const ranked = [...cliMap.values()].sort((a, b) => b.valor - a.valor).slice(0, 15);
              const maxVal = ranked.length > 0 ? ranked[0].valor : 1;
              return (
                <div className="space-y-2">
                  <div className="bg-emerald-50 p-3 rounded-2xl border border-emerald-100 flex justify-between items-center"><p className="text-[10px] font-black text-emerald-600 uppercase">Clientes Ativos no Periodo</p><p className="text-sm font-black text-emerald-800">{ranked.length}</p></div>
                  {ranked.map((c, i) => (
                    <div key={i} className="bg-white p-3 rounded-2xl border border-gray-100 shadow-sm">
                      <div className="flex justify-between items-center mb-2"><span className="font-bold text-xs text-gray-800 uppercase">{i + 1}. {c.nome}</span><span className="text-xs font-black text-emerald-600">{c.qtd} pedidos</span></div>
                      <div className="w-full bg-gray-100 rounded-full h-2"><div className="bg-emerald-500 h-2 rounded-full transition-all" style={{ width: `${(c.valor / maxVal) * 100}%` }}></div></div>
                      <p className="text-[9px] text-gray-400 font-bold mt-1">R$ {c.valor.toFixed(2)} em compras</p>
                    </div>
                  ))}
                  {ranked.length === 0 && <p className="text-center text-gray-400 text-xs font-bold py-8">Nenhuma venda no periodo</p>}
                </div>
              );
            })()}

            {reportFilter === 'CATEGORIAS' && (() => {
              const catMap = new Map<string, { nome: string; qtd: number; valor: number }>();
              salesInPeriod.forEach(s => {
                (s.itens || []).forEach((item: any) => {
                  const prod = props.products.find(p => p.id === item.produtoId);
                  const catId = prod?.categoryId || 'sem-categoria';
                  const catName = props.categories.find(c => c.id === catId)?.name || 'Sem Categoria';
                  const ex = catMap.get(catId) || { nome: catName, qtd: 0, valor: 0 };
                  catMap.set(catId, { nome: ex.nome, qtd: ex.qtd + (item.quantidade || 0), valor: ex.valor + (item.quantidade || 0) * (item.precoVenda || 0) });
                });
              });
              const ranked = [...catMap.values()].sort((a, b) => b.valor - a.valor);
              const totalValor = ranked.reduce((a, c) => a + c.valor, 0) || 1;
              const colors = ['bg-blue-500', 'bg-emerald-500', 'bg-purple-500', 'bg-amber-500', 'bg-rose-500', 'bg-indigo-500', 'bg-cyan-500'];
              return (
                <div className="space-y-2">
                  <div className="bg-indigo-50 p-3 rounded-2xl border border-indigo-100 flex justify-between items-center"><p className="text-[10px] font-black text-indigo-600 uppercase">Total por Categorias</p><p className="text-sm font-black text-indigo-800">R$ {ranked.reduce((a,c)=>a+c.valor,0).toFixed(2)}</p></div>
                  {ranked.map((c, i) => (
                    <div key={i} className="bg-white p-3 rounded-2xl border border-gray-100 shadow-sm">
                      <div className="flex justify-between items-center mb-2"><span className="font-bold text-xs text-gray-800 uppercase">{c.nome}</span><span className="text-xs font-black text-gray-500">{((c.valor / totalValor) * 100).toFixed(1)}%</span></div>
                      <div className="w-full bg-gray-100 rounded-full h-2"><div className={`${colors[i % colors.length]} h-2 rounded-full transition-all`} style={{ width: `${(c.valor / totalValor) * 100}%` }}></div></div>
                      <div className="flex justify-between mt-1"><p className="text-[9px] text-gray-400 font-bold">{c.qtd} unidades</p><p className="text-[9px] font-black text-gray-700">R$ {c.valor.toFixed(2)}</p></div>
                    </div>
                  ))}
                  {ranked.length === 0 && <p className="text-center text-gray-400 text-xs font-bold py-8">Nenhuma venda no periodo</p>}
                </div>
              );
            })()}

            {reportFilter === 'VENDEDORES' && (() => {
              const venMap = new Map<string, { nome: string; qtd: number; valor: number; comissao: number }>();
              salesInPeriod.forEach(s => {
                const nome = props.users.find(u => u.id === s.vendedorId)?.nome || '?';
                const ex = venMap.get(s.vendedorId) || { nome, qtd: 0, valor: 0, comissao: 0 };
                const comVal = props.commissions.filter(c => c.saleId === s.id).reduce((a, c) => a + (c.valor || 0), 0);
                venMap.set(s.vendedorId, { nome, qtd: ex.qtd + 1, valor: ex.valor + (s.valorTotal || 0), comissao: ex.comissao + comVal });
              });
              const ranked = [...venMap.values()].sort((a, b) => b.valor - a.valor);
              return (
                <div className="space-y-2">
                  <div className="bg-purple-50 p-3 rounded-2xl border border-purple-100 flex justify-between items-center"><p className="text-[10px] font-black text-purple-600 uppercase">Performance dos Vendedores</p><p className="text-sm font-black text-purple-800">{ranked.length} vendedores</p></div>
                  {ranked.map((v, i) => (
                    <div key={i} className="bg-white p-4 rounded-2xl border border-gray-100 shadow-sm">
                      <div className="flex justify-between items-center mb-1"><span className="font-bold text-sm text-gray-800 uppercase">{i + 1}. {v.nome}</span><span className="text-xs font-black text-blue-600">R$ {v.valor.toFixed(2)}</span></div>
                      <div className="grid grid-cols-2 gap-2 mt-2">
                        <div className="bg-gray-50 p-2 rounded-xl text-center"><p className="text-[8px] font-black text-gray-400 uppercase">Pedidos</p><p className="text-xs font-black text-gray-800">{v.qtd}</p></div>
                        <div className="bg-emerald-50 p-2 rounded-xl text-center"><p className="text-[8px] font-black text-emerald-400 uppercase">Comissao</p><p className="text-xs font-black text-emerald-700">R$ {v.comissao.toFixed(2)}</p></div>
                      </div>
                    </div>
                  ))}
                  {ranked.length === 0 && <p className="text-center text-gray-400 text-xs font-bold py-8">Nenhuma venda no periodo</p>}
                </div>
              );
            })()}

            {reportFilter === 'DIVIDAS' && (() => {
              const dividas = props.sales.filter(ehContaAReceber);
              const totalDivida = dividas.reduce((a, s) => a + saldoAberto(s), 0);
              const vencidas = dividas.filter(s => s.dataVencimento && new Date(s.dataVencimento) <= new Date());
              const totalVencido = vencidas.reduce((a, s) => a + ((s.valorTotal || 0) - (s.valorPago || 0)), 0);
              const porCliente = new Map<string, { nome: string; total: number; qtd: number; vencido: number }>();
              dividas.forEach(s => {
                const nome = props.clients.find(c => c.id === s.clientId)?.nomeFantasia || '?';
                const saldo = (s.valorTotal || 0) - (s.valorPago || 0);
                const isVencido = s.dataVencimento && new Date(s.dataVencimento) <= new Date();
                const ex = porCliente.get(s.clientId) || { nome, total: 0, qtd: 0, vencido: 0 };
                porCliente.set(s.clientId, { nome, total: ex.total + saldo, qtd: ex.qtd + 1, vencido: ex.vencido + (isVencido ? saldo : 0) });
              });
              const ranked = [...porCliente.values()].sort((a, b) => b.total - a.total);
              return (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="bg-rose-50 p-4 rounded-2xl border border-rose-100 shadow-sm"><p className="text-[9px] font-black text-rose-400 uppercase">Total em Aberto</p><p className="text-base sm:text-xl font-black text-rose-700 mt-1 tabular-nums break-words">R$ {totalDivida.toFixed(2)}</p><p className="text-[9px] text-rose-400 font-bold">{dividas.length} dividas</p></div>
                    <div className="bg-orange-50 p-4 rounded-2xl border border-orange-100 shadow-sm"><p className="text-[9px] font-black text-orange-400 uppercase">Total Vencido</p><p className="text-base sm:text-xl font-black text-orange-700 mt-1 tabular-nums break-words">R$ {totalVencido.toFixed(2)}</p><p className="text-[9px] text-orange-400 font-bold">{vencidas.length} vencidas</p></div>
                  </div>
                  <div className="space-y-2">
                    {ranked.map((c, i) => (
                      <div key={i} className="bg-white p-4 rounded-2xl border border-gray-100 shadow-sm">
                        <div className="flex justify-between items-center mb-2"><span className="font-bold text-xs text-gray-800 uppercase">{i + 1}. {c.nome}</span><span className="text-xs font-black text-rose-600">{c.qtd} dividas</span></div>
                        <div className="flex justify-between items-center"><span className="text-[10px] font-black text-gray-800">Saldo: R$ {c.total.toFixed(2)}</span>{c.vencido > 0 && <span className="text-[9px] font-black text-orange-600 bg-orange-50 px-2 py-0.5 rounded">R$ {c.vencido.toFixed(2)} vencido</span>}</div>
                      </div>
                    ))}
                    {ranked.length === 0 && <p className="text-center text-gray-400 text-xs font-bold py-8">Nenhuma divida pendente</p>}
                  </div>
                </div>
              );
            })()}

            {reportFilter === 'PRODUTOS_RENTAVEIS' && (() => {
              const pr = produtosRentaveis;
              const maxLucro = pr.produtos.length > 0 ? (pr.produtos[0]?.lucroTotal || 1) : 1;
              return (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="bg-emerald-600 p-4 rounded-2xl shadow-lg text-white"><p className="text-[9px] font-black uppercase opacity-60">Lucro Total</p><p className="text-base sm:text-xl font-black mt-1 tabular-nums break-words">R$ {pr.totalLucro.toFixed(2)}</p><p className="text-[9px] font-bold opacity-50 mt-1">Receita - Custo</p></div>
                    <div className="bg-white p-4 rounded-2xl border border-gray-100 shadow-sm"><p className="text-[9px] font-black text-gray-400 uppercase">Margem Geral</p><p className="text-xl font-black text-emerald-600 mt-1">{pr.totalFaturamento > 0 ? ((pr.totalLucro / pr.totalFaturamento) * 100).toFixed(1) : '0.0'}%</p><p className="text-[9px] font-bold text-gray-400 mt-1">Lucro / Faturamento</p></div>
                    <div className="bg-white p-4 rounded-2xl border border-gray-100 shadow-sm"><p className="text-[9px] font-black text-gray-400 uppercase">Faturamento</p><p className="text-base sm:text-xl font-black text-blue-600 mt-1 tabular-nums break-words">R$ {pr.totalFaturamento.toFixed(2)}</p><p className="text-[9px] font-bold text-gray-400 mt-1">{pr.totalQtd} un vendidas</p></div>
                    <div className="bg-white p-4 rounded-2xl border border-gray-100 shadow-sm"><p className="text-[9px] font-black text-gray-400 uppercase">Custo Total</p><p className="text-base sm:text-xl font-black text-rose-500 mt-1 tabular-nums break-words">R$ {pr.totalCusto.toFixed(2)}</p><p className="text-[9px] font-bold text-gray-400 mt-1">Investimento no periodo</p></div>
                  </div>
                  {pr.produtos.length === 0 ? (
                    <p className="text-center text-gray-400 text-xs font-bold py-8">Nenhum produto vendido no periodo</p>
                  ) : (
                    <div className="space-y-2">
                      {pr.produtos.map((p, i) => {
                        const barW = Math.max(8, ((p?.lucroTotal || 0) / maxLucro) * 100);
                        const rankClr = i === 0 ? 'text-yellow-500' : i === 1 ? 'text-gray-400' : i === 2 ? 'text-amber-700' : 'text-gray-300';
                        return (
                          <div key={p?.id} className="bg-white p-4 rounded-2xl border border-gray-100 shadow-sm">
                            <div className="flex justify-between items-center mb-2">
                              <div className="flex items-center gap-2 min-w-0"><span className={`text-xs font-black ${rankClr} w-6 text-center`}>#{i + 1}</span><span className="font-bold text-xs text-gray-800 uppercase break-words">{p?.nome}</span></div>
                              <span className="text-xs font-black text-emerald-600 whitespace-nowrap ml-2">R$ {p?.lucroTotal.toFixed(2)}</span>
                            </div>
                            <div className="w-full bg-gray-100 rounded-full h-2 mb-2 overflow-hidden"><div className="h-full bg-gradient-to-r from-emerald-400 to-emerald-600 rounded-full transition-all" style={{ width: `${barW}%` }}></div></div>
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                              <div className="bg-gray-50 rounded-xl px-2 py-1.5 text-center"><p className="text-[9px] font-black text-gray-400 uppercase">Custo Un.</p><p className="text-[10px] font-black text-gray-700">R$ {p?.custoUnit}</p></div>
                              <div className="bg-gray-50 rounded-xl px-2 py-1.5 text-center"><p className="text-[9px] font-black text-gray-400 uppercase">Venda Média</p><p className="text-[10px] font-black text-blue-600">R$ {p?.vendaMediaReal}</p></div>
                              <div className="bg-gray-50 rounded-xl px-2 py-1.5 text-center"><p className="text-[9px] font-black text-gray-400 uppercase">Margem</p><p className="text-[10px] font-black text-emerald-600">{p?.margemPercent}%</p></div>
                              <div className="bg-gray-50 rounded-xl px-2 py-1.5 text-center"><p className="text-[9px] font-black text-gray-400 uppercase">Unid.</p><p className="text-[10px] font-black text-gray-700">{p?.qtd}</p></div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })()}
            </>);
          })()}
        </div>
      )}

      {/* BLOCO 108: ERP Fiscal & Automações (hub organizado) */}
      {activeTab === 'CONFIG_ERP' && (
        <ConfiguracoesHub onBack={() => setActiveTab('SETTINGS')} onAbrirMovimentos={() => setActiveTab('ESTOQUE_MOV')} />
      )}

      {/* BLOCO 108: Kardex — todas as entradas e saidas de estoque */}
      {activeTab === 'ESTOQUE_MOV' && (
        <MovimentacoesEstoque onBack={() => setActiveTab('SETTINGS')} />
      )}

      {activeTab === 'CONTAS_RECEBER' && (
        <div className="space-y-4">
          <header className="px-1 flex justify-between items-center">
            <div className="flex items-center gap-2.5">
              <span className="w-9 h-9 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center shrink-0"><i className="fa-solid fa-file-invoice-dollar text-sm"></i></span>
              <div>
                <h2 className="text-2xl font-black text-gray-800 tracking-tight">Contas a Receber</h2>
                <p className="text-[10px] text-gray-400 font-bold uppercase mt-1">Vendas a prazo pendentes</p>
              </div>
            </div>
            <button
              onClick={() => setFilterOverdueOnly(!filterOverdueOnly)}
              className={`px-4 py-2 rounded-xl text-[10px] font-black uppercase transition-all flex items-center gap-2 shadow-sm ${filterOverdueOnly ? 'bg-rose-600 text-white' : 'bg-white text-gray-400 border border-gray-100'}`}
            >
              <i className={`fa-solid ${filterOverdueOnly ? 'fa-calendar-exclamation' : 'fa-calendar-days'}`}></i>
              {filterOverdueOnly ? 'Vencidas' : 'Todas'}
            </button>
          </header>

          <div className="flex flex-wrap bg-gray-100 p-1 rounded-2xl mx-1 shadow-inner overflow-hidden gap-1">
            {(['TODOS', 'COMUM', 'CHEQUE', 'BOLETO'] as const).map(t => (
              <button
                key={t}
                onClick={() => setCreditTypeFilter(t)}
                className={`flex-1 min-w-[70px] py-2 rounded-xl text-[9px] font-black uppercase transition-all flex items-center justify-center gap-1 ${creditTypeFilter === t ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-400'}`}
              >
                <i className={`fa-solid ${CREDIT_ICON[t]} text-[8px] opacity-70`}></i>{t}
              </button>
            ))}
          </div>

          <div className="px-1">
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Buscar cliente..." className="w-full p-4 bg-white border border-gray-100 rounded-2xl shadow-sm text-sm outline-none focus:ring-2 focus:ring-blue-100" />
          </div>

          {/* BLOCO 108: visual NOVO do contas a receber — hero + agrupado por
              cliente (intuitivo, o que o dono pediu). As acoes completas por
              venda (receber/comprovante/foto) continuam na lista de baixo. */}
          <AReceberPanel
            sales={contasAReceber as unknown as any[]}
            clients={props.clients as unknown as any[]}
            onRegistrarPagamento={(s: any) => {
              const sale = contasAReceber.find((x: any) => x.id === s.id) || s;
              const saldo = Number((((sale as any).valorTotal ?? 0) - ((sale as any).valorPago ?? 0)).toFixed(2));
              setShowReceiveModal(sale as any);
              setValorRecebidoParcial(saldo.toString());
            }}
          />

          <p className="text-[9px] font-black text-gray-400 uppercase px-2 pt-1 flex items-center gap-1.5"><i className="fa-solid fa-hand-pointer"></i>Ações completas por venda:</p>

          <div className="grid gap-3">
            {contasAReceber.map(s => {
              const saldo = Number(((s.valorTotal ?? 0) - (s.valorPago ?? 0)).toFixed(2));
              const today = new Date(); today.setHours(0,0,0,0);
              const dueDate = s.dataVencimento ? new Date(s.dataVencimento) : null;
              if (dueDate) dueDate.setHours(0,0,0,0);
              const isOverdue = dueDate ? dueDate <= today : false;
              const clientName = nomeClienteDe(s.clientId);
              const vendedorName = props.users.find(u => u.id === s.vendedorId)?.nome || 'N/D';

              return (
              <div key={s.id} className={`p-5 rounded-3xl border shadow-sm flex flex-col transition-all min-w-0 ${isOverdue ? 'bg-rose-50 border-rose-200' : 'bg-white border-gray-100'}`}>
                <div className="flex justify-between items-start mb-2 gap-2">
                   <div className="flex-1 pr-4 min-w-0">
                      <h4 className={`font-bold text-sm leading-tight uppercase break-words ${isOverdue ? 'text-rose-900' : 'text-gray-800'}`}>{clientName}</h4>
                      <p className="text-[9px] font-bold text-blue-500 mt-0.5 uppercase"><i className="fa-solid fa-user-tag mr-1"></i>{vendedorName}</p>
                      <div className="flex flex-col mt-2">
                        <span className={`text-[9px] font-black uppercase ${isOverdue ? 'text-rose-600' : 'text-gray-400'}`}>Vencimento</span>
                        <span className={`text-xs font-black ${isOverdue ? 'text-rose-700' : 'text-gray-800'}`}>{s.dataVencimento ? new Date(s.dataVencimento).toLocaleDateString() : 'N/D'}</span>
                        <span className="text-[9px] font-black uppercase text-blue-600 mt-1 break-all">{s.detalhePagamento || 'COMUM'}</span>
                      </div>
                      {s.detalhePagamento && (
                        <div className="mt-3 space-y-1">
                          <p className="text-[9px] font-black text-gray-400 uppercase">Historico de Recebimentos:</p>
                          <div className="bg-gray-50/50 p-2 rounded-xl border border-gray-100 max-h-24 overflow-y-auto">
                            {s.detalhePagamento.split('|').map((log, i) => (
                              <p key={i} className="text-[9px] font-bold text-gray-500 border-b border-gray-100 last:border-0 pb-1 mb-1 break-all">{log.trim()}</p>
                            ))}
                          </div>
                        </div>
                      )}
                   </div>
                   <div className="text-right">
                      <span className={`text-[9px] font-black px-2 py-0.5 rounded uppercase ${isOverdue ? 'bg-rose-600 text-white animate-pulse' : 'bg-orange-100 text-orange-600'}`}>{isOverdue ? 'VENCIDO' : 'PENDENTE'}</span>
                      <p className="text-base sm:text-lg font-black mt-2 text-rose-600 tabular-nums break-words">Saldo: R$ {saldo.toFixed(2)}</p>
                   </div>
                </div>
                <button onClick={(e) => { e.stopPropagation(); setShowReceiveModal(s); setValorRecebidoParcial(saldo.toString()); }} className={`w-full py-3 rounded-2xl text-[10px] font-black uppercase mt-3 shadow-lg active:scale-95 ${isOverdue ? 'bg-rose-600 text-white' : 'bg-emerald-600 text-white'}`}>Receber Agora</button>
                <div className="flex gap-2 mt-2">
                  {(s.comprovanteFoto || comprovanteLocal[s.id] || s.metodoPagamento === 'PIX') ? (
                    <>
                      <button onClick={async (e) => { e.stopPropagation(); const foto = s.comprovanteFoto || comprovanteLocal[s.id] || await saleService.getComprovanteFoto(s.id).catch(() => null); if (!foto) { showToast('Nenhum comprovante anexado ainda.', 'error'); return; } setComprovanteModalSale(s); setComprovantePreview(foto); }} className="flex-1 py-2.5 rounded-xl text-[9px] font-black uppercase bg-blue-50 text-blue-600 active:scale-95 flex items-center justify-center gap-1.5 border border-blue-100">
                        <i className="fa-solid fa-image"></i>Ver Foto
                      </button>
                      <button onClick={(e) => { e.stopPropagation(); handleComprovanteShare({ ...s, comprovanteFoto: s.comprovanteFoto || comprovanteLocal[s.id] }); }} className="flex-1 py-2.5 rounded-xl text-[9px] font-black uppercase bg-emerald-50 text-emerald-600 active:scale-95 flex items-center justify-center gap-1.5 border border-emerald-100">
                        <i className="fa-brands fa-whatsapp"></i>Compartilhar
                      </button>
                    </>
                  ) : (
                    <button onClick={(e) => { e.stopPropagation(); setComprovanteModalSale(s); setComprovantePreview(null); setTimeout(() => comprovanteFileInputRef.current?.click(), 100); }} className="w-full py-2.5 rounded-xl text-[9px] font-black uppercase bg-amber-50 text-amber-600 active:scale-95 flex items-center justify-center gap-1.5 border border-amber-100">
                      <i className="fa-solid fa-camera"></i>Tirar Foto do Comprovante
                    </button>
                  )}
                </div>
                {fotoEntregaMap[s.id] && (
                  <button onClick={(e) => { e.stopPropagation(); abrirFotoEntrega(s); }} disabled={fotoEntregaLoading === s.id} className="w-full py-2.5 rounded-xl text-[9px] font-black uppercase mt-2 bg-teal-50 text-teal-600 active:scale-95 flex items-center justify-center gap-1.5 border border-teal-100">
                    <i className={`fa-solid ${fotoEntregaLoading === s.id ? 'fa-spinner fa-spin' : 'fa-truck-fast'}`}></i>Foto da Entrega (Entregador)
                  </button>
                )}
              </div>
            )})}
          </div>
        </div>
      )}

      {/* BLOCO 219: baixa automática — como funciona, frequência do sync, filas, log e botões de sync */}
      {/* BLOCO 221: botão "Log" leva para a tela limpa LOG_BAIXAS */}
      {activeTab === 'CONCILIACAO' && <ConciliacaoView showToast={showToast} onAbrirLogBaixas={() => setActiveTab('LOG_BAIXAS')} />}
      {/* BLOCO 221: LOG DE BAIXAS — tela limpa com cada baixa na ordem em que aconteceu */}
      {activeTab === 'LOG_BAIXAS' && <LogBaixasView showToast={showToast} />}

      {activeTab === 'COMPROVANTES' && (
        <div className="space-y-4">
          <header className="px-1 flex justify-between items-center">
            <div className="flex items-center gap-2.5">
              <span className="w-9 h-9 rounded-xl bg-teal-50 text-teal-600 flex items-center justify-center shrink-0"><i className="fa-solid fa-clipboard-check text-sm"></i></span>
              <div>
                <h2 className="text-2xl font-black text-gray-800 tracking-tight">Comprovantes Pix</h2>
                <p className="text-[10px] text-gray-400 font-bold uppercase mt-1">Pagamentos enviados pelo portal do cliente</p>
              </div>
            </div>
            <button onClick={loadComprovantes} className="w-10 h-10 bg-white text-blue-600 rounded-xl flex items-center justify-center shadow-sm border border-gray-100 active:scale-90"><i className={`fa-solid fa-rotate ${comprovantesLoading ? 'animate-spin' : ''}`}></i></button>
          </header>

          <div className="flex flex-wrap bg-gray-100 p-1 rounded-2xl mx-1 shadow-inner overflow-hidden gap-1">
            {(['PENDENTE', 'CONFIRMADO', 'REJEITADO', 'TODOS'] as const).map(t => (
              <button
                key={t}
                onClick={() => setComprovantesFilter(t)}
                className={`flex-1 min-w-[70px] py-2 rounded-xl text-[9px] font-black uppercase transition-all flex items-center justify-center gap-1 ${comprovantesFilter === t ? 'bg-white text-blue-600 shadow-sm' : 'text-gray-400'}`}
              >
                <i className={`fa-solid ${COMPROVANTE_ICON[t]} text-[8px] opacity-70`}></i>{t === 'PENDENTE' ? `Pendentes (${comprovantes.filter(c => c.status === 'PENDENTE').length})` : t === 'CONFIRMADO' ? 'Confirmados' : t === 'REJEITADO' ? 'Recusados' : 'Todos'}
              </button>
            ))}
          </div>

          {comprovantesLoading && comprovantes.length === 0 ? (
            <div className="bg-white rounded-2xl p-10 text-center border border-gray-100 mx-1">
              <div className="w-8 h-8 border-4 border-blue-100 border-t-blue-500 rounded-full animate-spin mx-auto"></div>
            </div>
          ) : filteredComprovantes.length === 0 ? (
            <div className="bg-white rounded-2xl p-10 text-center border border-gray-100 mx-1">
              <i className="fa-solid fa-clipboard-check text-gray-200 text-4xl mb-3 block"></i>
              <p className="text-xs text-gray-400 font-semibold">Nenhum comprovante aqui</p>
            </div>
          ) : (
            <div className="grid gap-3">
              {filteredComprovantes.map(c => {
                const clientName = nomeClienteDe(c.client_id);
                const sale = props.sales.find(s => s.id === c.sale_id);
                const saldo = sale ? Number(((sale.valorTotal ?? 0) - (sale.valorPago ?? 0)).toFixed(2)) : null;
                const isPending = c.status === 'PENDENTE';

                return (
                  <div key={c.id} className={`p-4 rounded-3xl border shadow-sm transition-all ${c.status === 'PENDENTE' ? 'bg-white border-amber-200' : c.status === 'CONFIRMADO' ? 'bg-white border-emerald-100' : 'bg-white border-rose-100'}`}>
                    <div className="flex items-start gap-3">
                      <button onClick={() => abrirFotoComprovante(c.id, clientName)} className="w-16 h-16 rounded-2xl bg-gray-50 border border-gray-100 flex flex-col items-center justify-center gap-1 shrink-0 active:scale-95" title="Ver comprovante">
                        <i className="fa-solid fa-image text-gray-300 text-lg"></i>
                        <span className="text-[9px] font-black text-gray-300 uppercase">Ver foto</span>
                      </button>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <h4 className="font-bold text-sm text-gray-800 uppercase break-words">{clientName}</h4>
                          <span className={`text-[9px] font-black px-2 py-0.5 rounded uppercase shrink-0 ${c.status === 'PENDENTE' ? 'bg-amber-100 text-amber-700 animate-pulse' : c.status === 'CONFIRMADO' ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}`}>
                            {c.status === 'PENDENTE' ? 'EM ANALISE' : c.status === 'CONFIRMADO' ? 'CONFIRMADO' : 'RECUSADO'}
                          </span>
                        </div>
                        <p className="text-[9px] text-gray-400 font-bold mt-1">
                          {new Date(c.created_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })}{c.txid ? ` • ID ${c.txid}` : ''}
                        </p>
                        {c.observacao && <p className="text-[9px] text-gray-500 font-semibold mt-1 italic break-words">"{c.observacao}"</p>}
                        {c.status !== 'PENDENTE' && c.review_note && <p className="text-[9px] text-rose-500 font-bold mt-1">Obs: {c.review_note}</p>}
                      </div>
                      <div className="text-right shrink-0">
                        <p className="text-base font-black text-gray-800">R$ {Number(c.valor).toFixed(2)}</p>
                        {saldo !== null && saldo > 0 && <p className="text-[8px] font-black text-rose-400 uppercase mt-0.5">Saldo: R$ {saldo.toFixed(2)}</p>}
                      </div>
                    </div>
                    {isPending && (
                      <div className="flex gap-2 mt-3">
                        <button onClick={() => handleRevisarComprovante(c.id, 'CONFIRMAR')} className="flex-1 py-3 rounded-2xl text-[10px] font-black uppercase bg-emerald-600 text-white active:scale-95 shadow-md flex items-center justify-center gap-1.5"><i className="fa-solid fa-check"></i>Confirmar e Baixar Divida</button>
                        <button onClick={() => handleRevisarComprovante(c.id, 'REJEITAR')} className="px-5 py-3 rounded-2xl text-[10px] font-black uppercase bg-rose-50 text-rose-600 border border-rose-100 active:scale-95" title="Recusar comprovante"><i className="fa-solid fa-xmark"></i></button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {activeTab === 'ENTREGAS' && <AdminEntregas />}
      {/* BLOCO 79: Lucro por Rota — faturamento x custo dos produtos vendidos, rota por rota */}
      {activeTab === 'LUCRO' && <LucroRotas />}

      {activeTab === 'BACKUP' && (
        <div className="space-y-4">
          <header className="px-1">
            <h2 className="text-2xl font-black text-gray-800 tracking-tight">Backup de Dados</h2>
            <p className="text-[10px] text-gray-400 font-bold uppercase mt-1">Exporte seus dados para seguranca</p>
          </header>

          <div className="bg-blue-50 p-4 rounded-2xl border border-blue-100 mx-1">
            <div className="flex items-center gap-3 mb-3">
              <div className="w-10 h-10 bg-blue-100 rounded-xl flex items-center justify-center"><i className="fa-solid fa-circle-info text-blue-600"></i></div>
              <div>
                <p className="text-[10px] font-black text-blue-800 uppercase">Formato de Exportacao</p>
                <p className="text-[9px] text-blue-500 font-bold">CSV para planilhas, JSON para dados completos</p>
              </div>
            </div>
            <div className="flex gap-2">
              <button onClick={() => setBackupFormat('csv')} className={`flex-1 py-2.5 rounded-xl text-[10px] font-black uppercase transition-all ${backupFormat === 'csv' ? 'bg-blue-600 text-white shadow-sm' : 'bg-white text-gray-400 border border-gray-100'}`}>CSV</button>
              <button onClick={() => setBackupFormat('json')} className={`flex-1 py-2.5 rounded-xl text-[10px] font-black uppercase transition-all ${backupFormat === 'json' ? 'bg-blue-600 text-white shadow-sm' : 'bg-white text-gray-400 border border-gray-100'}`}>JSON</button>
            </div>
          </div>

          <div className="grid gap-3">
            {[
              { key: 'clientes', label: 'Base de Clientes', icon: 'fa-users', color: 'bg-blue-50 text-blue-600 border-blue-100', desc: `${props.clients.length} clientes cadastrados` },
              { key: 'vendas', label: 'Historico de Vendas', icon: 'fa-receipt', color: 'bg-emerald-50 text-emerald-600 border-emerald-100', desc: `${props.sales.length} vendas registradas` },
              { key: 'comissoes', label: 'Comissoes', icon: 'fa-percent', color: 'bg-purple-50 text-purple-600 border-purple-100', desc: `${props.commissions.length} comissoes` },
              { key: 'produtos', label: 'Catalogo de Produtos', icon: 'fa-box', color: 'bg-amber-50 text-amber-600 border-amber-100', desc: `${props.products.length} produtos` },
              { key: 'vendedores', label: 'Vendedores', icon: 'fa-users-gear', color: 'bg-teal-50 text-teal-600 border-teal-100', desc: `${props.users.filter(u => u.role === 'VENDEDOR').length} vendedores` },
              { key: 'cargas', label: 'Cargas Atuais', icon: 'fa-truck-ramp-box', color: 'bg-orange-50 text-orange-600 border-orange-100', desc: `${props.cargas.length} registros de carga` },
              { key: 'despesas', label: 'Despesas', icon: 'fa-money-bill-trend-up', color: 'bg-red-50 text-red-600 border-red-100', desc: `${props.expenses.length} despesas registradas` },
              { key: 'financeiro', label: 'Financeiro Completo', icon: 'fa-coins', color: 'bg-rose-50 text-rose-600 border-rose-100', desc: 'Vendas + recebimentos + comissoes + despesas' },
              { key: 'tudo', label: 'Backup Completo', icon: 'fa-shield-halved', color: 'bg-gray-900 text-white border-gray-900', desc: 'Todos os dados do sistema' },
            ].map(item => (
              <div key={item.key} className={`p-4 rounded-2xl border shadow-sm flex items-center gap-4 ${item.color} transition-all active:scale-[0.98]`}>
                <div className="w-12 h-12 rounded-xl bg-white/60 flex items-center justify-center flex-shrink-0"><i className={`fa-solid ${item.icon} text-lg`}></i></div>
                <div className="flex-1 min-w-0"><h4 className="font-black text-sm uppercase">{item.label}</h4><p className="text-[9px] font-bold opacity-70 mt-0.5">{item.desc}</p></div>
                <button onClick={() => {
                  const fmt = backupFormat;
                  if (fmt === 'json') {
                    let data: any; let filename: string;
                    if (item.key === 'clientes') { data = props.clients; filename = 'clientes.json'; }
                    else if (item.key === 'vendas') { data = props.sales.map(s => ({ ...s, itens: s.itens, data: s.data?.toISOString?.() || s.data, dataVencimento: s.dataVencimento?.toISOString?.() || s.dataVencimento })); filename = 'vendas.json'; }
                    else if (item.key === 'comissoes') { data = { comissoes: props.commissions, pagamentos: props.payoutLogs }; filename = 'comissoes.json'; }
                    else if (item.key === 'produtos') { data = props.products; filename = 'produtos.json'; }
                    else if (item.key === 'vendedores') { data = props.users.filter(u => u.role === 'VENDEDOR'); filename = 'vendedores.json'; }
                    else if (item.key === 'cargas') { data = props.cargas; filename = 'cargas.json'; }
                    else if (item.key === 'despesas') { data = props.expenses; filename = 'despesas.json'; }
                    else if (item.key === 'financeiro') { data = { vendas: props.sales, recebimentos: props.payoutLogs, comissoes: props.commissions, despesas: props.expenses }; filename = 'financeiro.json'; }
                    else { data = { clientes: props.clients, vendas: props.sales, produtos: props.products, comissoes: props.commissions, pagamentos: props.payoutLogs, usuarios: props.users, despesas: props.expenses, categorias: props.categories, cargas: props.cargas }; filename = 'backup-completo.json'; }
                    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
                    const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = filename; a.click(); URL.revokeObjectURL(url);
                  } else {
                    let csv: string = ''; let filename: string;
                    const esc = (v: any) => String(v ?? '').replace(/"/g, '""');
                    const csvRow = (cols: string[]) => cols.map(c => `"${esc(c)}"`).join(',') + '\n';
                    if (item.key === 'clientes') {
                      csv = csvRow(['Nome Fantasia', 'Nome', 'Telefone', 'Endereco', 'Bairro', 'Dia Roteiro', 'Rota', 'Ativo']);
                      props.clients.forEach(c => { csv += csvRow([c.nomeFantasia, c.nome || '', c.telefone || '', c.endereco || '', c.bairro || '', String(c.diaRoteiro || ''), c.rota || '', String(c.ativo ?? true)]); });
                      filename = 'clientes.csv';
                    } else if (item.key === 'vendas') {
                      csv = csvRow(['ID', 'Data', 'Cliente', 'Vendedor', 'Valor Total', 'Valor Pago', 'Metodo', 'Status', 'Vencimento']);
                      props.sales.forEach(s => { csv += csvRow([s.id, s.data?.toLocaleDateString?.() || '', props.clients.find(c => c.id === s.clientId)?.nomeFantasia || '', props.users.find(u => u.id === s.vendedorId)?.nome || '', String(s.valorTotal || 0), String(s.valorPago || 0), s.metodoPagamento, s.statusPagamento, s.dataVencimento?.toLocaleDateString?.() || '']); });
                      filename = 'vendas.csv';
                    } else if (item.key === 'comissoes') {
                      csv = csvRow(['Vendedor', 'Valor', 'Status', 'Data Geracao']);
                      props.commissions.forEach(c => { csv += csvRow([props.users.find(u => u.id === c.vendedorId)?.nome || '', String(c.valor || 0), c.status, c.dataGeracao?.toLocaleDateString?.() || '']); });
                      filename = 'comissoes.csv';
                    } else if (item.key === 'produtos') {
                      csv = csvRow(['Nome', 'Custo', 'Venda', 'Comissao %', 'Estoque', 'Ativo', 'Categoria']);
                      props.products.forEach(p => { csv += csvRow([p.nome, String(p.precoCusto || 0), String(p.precoVenda || 0), String(p.comissaoPercentual || 0), String(p.estoquePrincipal || 0), String(p.ativo ?? true), props.categories.find(c => c.id === p.categoryId)?.name || '']); });
                      filename = 'produtos.csv';
                    } else if (item.key === 'vendedores') {
                      csv = csvRow(['Nome', 'Telefone', 'Rota', 'Placa Veiculo']);
                      props.users.filter(u => u.role === 'VENDEDOR').forEach(u => { csv += csvRow([u.nome, u.telefone || '', u.rota || '', u.placaVeiculo || '']); });
                      filename = 'vendedores.csv';
                    } else if (item.key === 'cargas') {
                      csv = csvRow(['Vendedor', 'Produto', 'Quantidade']);
                      props.cargas.forEach(c => { csv += csvRow([props.users.find(u => u.id === c.vendedorId)?.nome || '', props.products.find(p => p.id === c.produtoId)?.nome || '', String(c.quantidade || 0)]); });
                      filename = 'cargas.csv';
                    } else if (item.key === 'despesas') {
                      csv = csvRow(['Vendedor', 'Descricao', 'Valor', 'Data']);
                      props.expenses.forEach(e => { csv += csvRow([props.users.find(u => u.id === e.sellerId)?.nome || '', e.descricao || '', String(e.valor || 0), new Date(e.createdAt).toLocaleDateString()]); });
                      filename = 'despesas.csv';
                    } else if (item.key === 'financeiro') {
                      csv = '=== VENDAS ===\n' + csvRow(['Data', 'Cliente', 'Vendedor', 'Valor Total', 'Metodo', 'Status']);
                      props.sales.forEach(s => { csv += csvRow([s.data?.toLocaleDateString?.() || '', props.clients.find(c => c.id === s.clientId)?.nomeFantasia || '', props.users.find(u => u.id === s.vendedorId)?.nome || '', String(s.valorTotal || 0), s.metodoPagamento, s.statusPagamento]); });
                      csv += '\n=== COMISSOES ===\n' + csvRow(['Vendedor', 'Valor', 'Status']);
                      props.commissions.forEach(c => { csv += csvRow([props.users.find(u => u.id === c.vendedorId)?.nome || '', String(c.valor || 0), c.status]); });
                      csv += '\n=== PAGAMENTOS ===\n' + csvRow(['Vendedor', 'Valor Pago', 'Tipo', 'Data']);
                      props.payoutLogs.forEach(p => { csv += csvRow([props.users.find(u => u.id === p.vendedorId)?.nome || '', String(p.valorPago || 0), p.tipo, p.dataPagamento?.toLocaleDateString?.() || '']); });
                      csv += '\n=== DESPESAS ===\n' + csvRow(['Vendedor', 'Descricao', 'Valor', 'Data']);
                      props.expenses.forEach(e => { csv += csvRow([props.users.find(u => u.id === e.sellerId)?.nome || '', e.descricao || '', String(e.valor || 0), new Date(e.createdAt).toLocaleDateString()]); });
                      filename = 'financeiro.csv';
                    } else {
                      csv = '=== CLIENTES ===\n' + csvRow(['Nome Fantasia', 'Telefone', 'Endereco', 'Rota']);
                      props.clients.forEach(c => { csv += csvRow([c.nomeFantasia, c.telefone || '', c.endereco || '', c.rota || '']); });
                      csv += '\n=== VENDAS ===\n' + csvRow(['Data', 'Cliente', 'Valor', 'Metodo', 'Status']);
                      props.sales.forEach(s => { csv += csvRow([s.data?.toLocaleDateString?.() || '', props.clients.find(c => c.id === s.clientId)?.nomeFantasia || '', String(s.valorTotal || 0), s.metodoPagamento, s.statusPagamento]); });
                      csv += '\n=== PRODUTOS ===\n' + csvRow(['Nome', 'Custo', 'Venda', 'Estoque']);
                      props.products.forEach(p => { csv += csvRow([p.nome, String(p.precoCusto || 0), String(p.precoVenda || 0), String(p.estoquePrincipal || 0)]); });
                      csv += '\n=== COMISSOES ===\n' + csvRow(['Vendedor', 'Valor', 'Status']);
                      props.commissions.forEach(c => { csv += csvRow([props.users.find(u => u.id === c.vendedorId)?.nome || '', String(c.valor || 0), c.status]); });
                      csv += '\n=== USUARIOS ===\n' + csvRow(['Nome', 'Telefone', 'Funcao']);
                      props.users.forEach(u => { csv += csvRow([u.nome, u.telefone || '', u.role]); });
                      filename = 'backup-completo.csv';
                    }
                    const BOM = '﻿';
                    const blob = new Blob([BOM + csv], { type: 'text/csv;charset=utf-8' });
                    const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = filename; a.click(); URL.revokeObjectURL(url);
                  }
                  showToast(`${item.label} exportado!`);
                }} className="bg-white/80 px-4 py-2.5 rounded-xl font-black text-[10px] uppercase active:scale-90 shadow-sm flex items-center gap-2"><i className="fa-solid fa-download"></i> Exportar</button>
              </div>
            ))}
          </div>

          <div className="bg-gray-50 p-4 rounded-2xl border border-gray-100 mx-1">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-gray-200 rounded-xl flex items-center justify-center"><i className="fa-solid fa-clock-rotate-left text-gray-500"></i></div>
              <div>
                <p className="text-[10px] font-black text-gray-700 uppercase">Ultimo Backup</p>
                <p className="text-[9px] text-gray-400 font-bold">{new Date().toLocaleDateString()} {new Date().toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})}</p>
              </div>
            </div>
          </div>
        </div>
      )}

      {showUserModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-[200] flex items-center justify-center p-6"><div className="bg-white w-full max-w-md rounded-[2rem] p-8 shadow-2xl overflow-y-auto max-h-[90dvh]"><h3 className="font-black text-gray-800 uppercase text-sm mb-6 text-center">{showUserModal === 'NEW' ? 'Novo Usuário' : 'Editar Usuário'}</h3><div className="flex flex-col items-center mb-6"><div onClick={() => userPhotoInputRef.current?.click()} className="w-24 h-24 bg-purple-100 text-purple-600 rounded-[2rem] flex items-center justify-center font-black overflow-hidden border-4 border-white shadow-xl cursor-pointer relative group transition-all hover:scale-105">{userForm.foto ? <img src={userForm.foto} className="w-full h-full object-cover" /> : <i className="fa-solid fa-camera text-2xl"></i>}</div><input type="file" ref={userPhotoInputRef} className="hidden" accept="image/*" onChange={handleUserPhotoUpload} /></div><div className="space-y-4"><div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Nome</label><input value={userForm.nome ?? ''} onChange={e => setUserForm({...userForm, nome: e.target.value})} placeholder="Nome Completo" className="w-full p-4 bg-gray-50 border rounded-2xl font-bold uppercase" /></div><div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Função / Perfil</label><select value={userForm.role || 'VENDEDOR'} onChange={e => setUserForm({...userForm, role: e.target.value as any})} className="w-full p-4 bg-gray-50 border rounded-2xl font-bold"><option value="VENDEDOR">Vendedor — vende PE e PV (também pode ser entregador)</option>{userForm.role === 'ENTREGADOR' && <option value="ENTREGADOR">Entregador — só entrega (antigo)</option>}<option value="SECRETARIO">Secretário — separa pedidos na base</option><option value="ADMIN">Administrador — acesso total</option></select></div><div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Telefone / WhatsApp</label><input value={userForm.telefone ?? ''} onChange={e => setUserForm({...userForm, telefone: e.target.value})} placeholder="Telefone" className="w-full p-4 bg-gray-50 border rounded-2xl font-bold" /></div>{(userForm.role || 'VENDEDOR') === 'VENDEDOR' && (<><div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Placa do Veículo</label><input value={userForm.placaVeiculo ?? ''} onChange={e => setUserForm({...userForm, placaVeiculo: e.target.value})} placeholder="Ex: ABC-1234" className="w-full p-4 bg-gray-50 border rounded-2xl font-bold uppercase" /></div>{showUserModal !== 'NEW' && (<div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Rota Responsável</label><select value={userForm.rota || 'ROTA_01'} onChange={e => setUserForm({...userForm, rota: e.target.value})} className="w-full p-4 bg-gray-50 border rounded-2xl font-bold">{Array.from({ length: 50 }).map((_, i) => { const r = `ROTA_${String(i + 1).padStart(2, '0')}`; return <option key={r} value={r}>Rota {String(i + 1).padStart(2, '0')}</option>; })}</select></div>)}</>)}<div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">{showUserModal === 'NEW' ? 'PIN de Acesso' : 'Novo PIN (deixe vazio para manter)'}</label><input type="password" value={userForm.pin ?? ''} onChange={e => setUserForm({...userForm, pin: e.target.value})} placeholder="123456" maxLength={8} className="w-full p-4 bg-gray-50 border rounded-2xl font-black text-center text-xl tracking-[0.5em]" /></div>{showUserModal !== 'NEW' && (<div className="bg-gray-50 border border-gray-100 rounded-2xl p-4"><div className="flex items-center justify-between"><label htmlFor="user_ativo" className="text-xs font-bold text-gray-700 uppercase">Acesso do usuário</label><button type="button" onClick={() => setUserForm({...userForm, ativo: userForm.ativo === false ? true : false})} className={`px-3 py-2 rounded-xl text-[9px] font-black uppercase flex items-center gap-1.5 active:scale-95 transition-all border ${userForm.ativo !== false ? 'bg-emerald-50 text-emerald-600 border-emerald-100' : 'bg-white text-gray-400 border-gray-200'}`}><i className={`fa-solid ${userForm.ativo !== false ? 'fa-toggle-on text-emerald-500' : 'fa-toggle-off'}`}></i>{userForm.ativo !== false ? 'Ligado' : 'Desligado'}</button></div><p className="text-[9px] font-semibold text-gray-400 mt-1.5 leading-snug">Desligado = card TRAVADO como DESLIGADO na tela inicial e PIN bloqueado.</p></div>)}<button onClick={handleSaveUser} className="w-full bg-purple-600 text-white font-black py-4 rounded-2xl shadow-xl active:scale-95 uppercase text-xs mt-4 tracking-widest">Salvar Usuário</button><button onClick={() => setShowUserModal(null)} className="w-full py-2 text-gray-400 font-bold text-[9px] uppercase text-center">Cancelar</button></div></div></div>
      )}

      {showClientModal && (() => {
        const aptoNfe = clienteAptoNfe({ cnpj: clientForm.cnpj, email: clientForm.email });
        // BLOCO 202 (correção do dono — "clico no botão de editar cliente e dá
        // erro"): o JSX do BLOCO 189 usa cpfDigitos para pintar o card do CPF,
        // mas a variável só existia DENTRO do handleSaveClient — ao abrir o
        // modal o React quebrava com "cpfDigitos is not defined" e o sistema
        // caía na tela de erro. Agora nasce aqui, no escopo do modal.
        const cpfDigitos = (clientForm.cpf || '').replace(/\D/g, '');
        return (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-[200] flex items-center justify-center p-6"><div className="bg-white w-full max-w-md rounded-[2rem] p-6 shadow-2xl overflow-y-auto max-h-[90dvh]"><h3 className="font-black text-gray-800 uppercase text-sm mb-6 text-center">{showClientModal === 'NEW' ? 'Novo Cliente' : 'Editar Cliente'}</h3><div className="space-y-4">
        {/* ===== BLOCO 1: DADOS FISCAIS (NO TOPO — define se o cliente apto a NF-e) ===== */}
        <div className="rounded-2xl bg-blue-50 border border-blue-100 overflow-hidden"><button type="button" onClick={() => setFiscalAberto(v => !v)} className="w-full px-4 py-4 flex items-center justify-between gap-2 active:opacity-80" aria-expanded={fiscalAberto}><p className="text-[9px] font-black text-blue-600 uppercase tracking-widest flex items-center gap-1"><i className="fa-solid fa-file-invoice"></i> Dados fiscais (NF-e / NFC-e)</p><span className="flex items-center gap-1.5 shrink-0">{aptoNfe ? <span className="text-[8px] font-black text-emerald-700 bg-emerald-100 border border-emerald-200 px-2 py-1 rounded-lg uppercase whitespace-nowrap"><i className="fa-solid fa-circle-check mr-1"></i>Apto a NF-e</span> : <span className="text-[8px] font-black text-gray-500 bg-white border border-gray-200 px-2 py-1 rounded-lg uppercase whitespace-nowrap">Preencher depois</span>}<i className={`fa-solid ${fiscalAberto ? 'fa-chevron-up' : 'fa-chevron-down'} text-blue-400 text-[9px]`}></i></span></button>{fiscalAberto && (<div className="bg-blue-50 border-t border-blue-100 p-4 space-y-3"><div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">CNPJ (do cliente — opcional, busca na Receita)</label><input value={clientForm.cnpj || ''} onChange={e => handleCnpjChange(e.target.value)} placeholder="00.000.000/0000-00" inputMode="numeric" className="w-full p-4 bg-white border rounded-2xl font-bold" />{cnpjBusca.msg && <p className={`text-[9px] font-bold leading-snug ${cnpjBusca.loading ? 'text-gray-500' : cnpjBusca.ok ? 'text-green-600' : 'text-amber-600'}`}>{cnpjBusca.msg}</p>}{cnpjBusca.ok && cnpjBusca.endereco && <p className="text-[9px] font-bold text-blue-700 bg-blue-100/60 border border-blue-200 rounded-xl px-3 py-2 leading-snug"><i className="fa-solid fa-map-location-dot mr-1"></i>{cnpjBusca.endereco}</p>}</div><div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Razão Social</label><input value={clientForm.razaoSocial || ''} onChange={e => setClientForm({...clientForm, razaoSocial: e.target.value})} placeholder="Nome oficial da empresa no CNPJ" className="w-full p-4 bg-white border rounded-2xl font-bold uppercase" /></div><div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Inscrição Estadual</label><input value={clientForm.inscricaoEstadual || ''} onChange={e => setClientForm({...clientForm, inscricaoEstadual: e.target.value})} placeholder="IE ou ISENTO" className="w-full p-4 bg-white border rounded-2xl font-bold uppercase" /></div><div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">CEP</label><input value={clientForm.enderecoCep || ''} onChange={e => handleCepChange(e.target.value)} placeholder="00000-000" inputMode="numeric" className="w-full p-4 bg-white border rounded-2xl font-bold" /></div><div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Número</label><input value={clientForm.enderecoNumero || ''} onChange={e => setClientForm({...clientForm, enderecoNumero: e.target.value})} placeholder="123" inputMode="numeric" className="w-full p-4 bg-white border rounded-2xl font-bold" /></div><div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Cidade (Município)</label><input value={clientForm.enderecoMunicipio || ''} onChange={e => setClientForm({...clientForm, enderecoMunicipio: e.target.value})} placeholder="Cidade" className="w-full p-4 bg-white border rounded-2xl font-bold uppercase" /></div><div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">UF</label><select value={clientForm.enderecoUf || ''} onChange={e => setClientForm({...clientForm, enderecoUf: e.target.value})} className="w-full p-4 bg-white border rounded-2xl font-bold"><option value="">—</option>{['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'].map(uf => (<option key={uf} value={uf}>{uf}</option>))}</select></div><div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Email (NF-e)</label><input type="email" value={clientForm.email || ''} onChange={e => setClientForm({...clientForm, email: e.target.value})} placeholder="financeiro@empresa.com" className="w-full p-4 bg-white border rounded-2xl font-bold min-w-0" /></div><p className="text-[8px] font-bold text-blue-400 leading-snug">CNPJ completo (14): razão social, endereço, telefone e o EMAIL para o XML da NF-e são buscados na Receita (OpenCNPJ) e preenchidos automaticamente. IE a Receita não publica — preencha se o cliente informar. Sem CNPJ o cadastro aceita igual — preencha depois em Editar Cliente; a venda sai NFC-e de consumidor (anônima).</p></div>)}</div>
        {/* ===== BLOCO 2: IDENTIFICAÇÃO ===== */}
        <div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Nome Fantasia (Estabelecimento)</label><input value={clientForm.nomeFantasia || ''} onChange={e => setClientForm({...clientForm, nomeFantasia: e.target.value})} placeholder="Nome Fantasia" className="w-full p-4 bg-gray-50 rounded-2xl font-bold uppercase" /></div><div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Nome do Cliente</label><input value={clientForm.nome || ''} onChange={e => setClientForm({...clientForm, nome: e.target.value})} placeholder="Nome real do cliente" className="w-full p-4 bg-gray-50 border rounded-2xl font-bold" /></div><div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Telefone</label><input value={clientForm.telefone || ''} onChange={e => setClientForm({...clientForm, telefone: e.target.value})} placeholder="Telefone" className="w-full p-4 bg-gray-50 border rounded-2xl font-bold" /></div>{/* ===== BLOCO 189: CPF DO CLIENTE — pagador do boleto a prazo. Obrigatório para cliente SEM CNPJ; o PDV (Bloco 187) usa: digitado na venda > CPF do cadastro > CNPJ. ===== */}<div className={`rounded-2xl p-4 space-y-2 border ${cpfDigitos.length === 11 ? 'bg-emerald-50 border-emerald-200' : 'bg-gray-50 border-gray-100'}`}><p className="text-[9px] font-black uppercase tracking-widest flex items-center gap-1" style={{ color: cpfDigitos.length === 11 ? '#059669' : '#9ca3af' }}><i className="fa-solid fa-id-card"></i> CPF do Cliente — Boleto a Prazo</p><input value={clientForm.cpf || ''} onChange={e => setClientForm({...clientForm, cpf: mascararCpf(e.target.value)})} placeholder="000.000.000-00" inputMode="numeric" className="w-full p-4 bg-white border rounded-2xl font-bold" /><p className="text-[8px] font-bold text-gray-500 leading-snug">Todo cliente SEM CNPJ deve ter o CPF aqui — é o documento que sai no BOLETO a prazo. Com o CPF no cadastro o vendedor não precisa pedir na venda. Cliente que quer NF-e usa o CNPJ e não precisa de CPF.</p>{cpfDigitos.length > 0 && cpfDigitos.length < 11 && <p className="text-[8px] font-black text-amber-600">CPF incompleto ({cpfDigitos.length}/11 dígitos).</p>}{cpfDigitos.length === 11 && !validaCpf(cpfDigitos) && <p className="text-[8px] font-black text-rose-600">CPF inválido — confira os números.</p>}{cpfDigitos.length === 11 && validaCpf(cpfDigitos) && <p className="text-[8px] font-black text-emerald-600"><i className="fa-solid fa-circle-check mr-1"></i>CPF ok — boleto nasce com esse documento.</p>}</div>
        {/* ===== BLOCO 3: ENDEREÇO DE VISITA ===== */}
        {/* BLOCO 64: Número/Sala também aqui (mesmo campo do bloco fiscal) — o número ficava escondido no bloco de NF-e e o endereço da fila/impressão saía sem número. */}
        <div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Endereço</label><input value={clientForm.endereco || ''} onChange={e => setClientForm({...clientForm, endereco: e.target.value})} placeholder="Endereço" className="w-full p-4 bg-gray-50 border rounded-2xl font-bold uppercase" /></div><div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Número / Sala</label><input value={clientForm.enderecoNumero || ''} onChange={e => setClientForm({...clientForm, enderecoNumero: e.target.value})} placeholder="Ex: 123 ou Sala 5" className="w-full p-4 bg-gray-50 border rounded-2xl font-bold uppercase" /></div><div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Bairro</label><input value={clientForm.bairro || ''} onChange={e => setClientForm({...clientForm, bairro: e.target.value})} placeholder="Bairro" className="w-full p-4 bg-gray-50 border rounded-2xl font-bold uppercase" /></div>
        {/* ===== BLOCO 4: ATENDIMENTO ===== */}
        <div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Dia de Atendimento</label><select value={clientForm.diaRoteiro ?? 1} onChange={e => setClientForm({...clientForm, diaRoteiro: parseInt(e.target.value)})} className="w-full p-4 bg-gray-50 border rounded-2xl font-bold">{[1, 2, 3, 4, 5, 6].map(d => (<option key={d} value={d}>{DIAS_SEMANA[d]}</option>))}</select></div><div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Rota</label><select value={clientForm.rota || availableRoutes[0] || 'ROTA_01'} onChange={e => setClientForm({ ...clientForm, rota: e.target.value, clienteEspecialGb: podeClienteEspecialGB(e.target.value) ? clientForm.clienteEspecialGb : false })} className="w-full p-4 bg-gray-50 border rounded-2xl font-bold">{availableRoutes.length > 0 ? availableRoutes.map(r => (<option key={r} value={r}>{formatRouteName(r)}</option>)) : <option value="ROTA_01">Sem rotas disponíveis</option>}</select></div>{/* ===== BLOCO 190: FREQUÊNCIA DE ATENDIMENTO — semanal (toda semana), quinzenal (a cada 15 dias) e mensal (a cada 4 semanas). A Rota do Dia do vendedor só mostra o cliente na semana do ciclo. ===== */}<div className="rounded-2xl p-4 space-y-3 border bg-indigo-50 border-indigo-100"><p className="text-[9px] font-black text-indigo-600 uppercase tracking-widest flex items-center gap-1"><i className="fa-solid fa-repeat"></i> Frequência de Atendimento — Roteiro</p><div className="grid grid-cols-2 gap-2"><div className="space-y-1"><label className="text-[8px] font-black text-gray-400 uppercase ml-1">Frequência</label><select value={clientForm.frequencia || 'SEMANAL'} onChange={e => { const f = e.target.value as FrequenciaTipo; const ciclo = cicloDe(f); setClientForm({ ...clientForm, frequencia: f, semanaReferencia: Math.min(clientForm.semanaReferencia || 1, ciclo) }); }} className="w-full p-4 bg-white border rounded-2xl font-bold"><option value="SEMANAL">Semanal — toda semana</option><option value="QUINZENAL">Quinzenal — a cada 15 dias</option><option value="MENSAL">Mensal — a cada 4 semanas</option></select></div>{cicloDe(clientForm.frequencia) > 1 && (<div className="space-y-1"><label className="text-[8px] font-black text-gray-400 uppercase ml-1">Semana do Ciclo</label><select value={clientForm.semanaReferencia || 1} onChange={e => setClientForm({ ...clientForm, semanaReferencia: parseInt(e.target.value) })} className="w-full p-4 bg-white border rounded-2xl font-bold">{Array.from({ length: cicloDe(clientForm.frequencia) }).map((_, i) => (<option key={i + 1} value={i + 1}>{cicloDe(clientForm.frequencia) === 2 ? `Semana ${i + 1 === 1 ? 'A' : 'B'}` : `Semana ${i + 1}`}</option>))}</select></div>)}</div><p className="text-[8px] font-bold text-indigo-500 leading-snug">SEMANAL: aparece toda semana no dia da visita. QUINZENAL: aparece 1 semana sim, 1 não. MENSAL: aparece 1 vez a cada 4 semanas. {rotuloSemanaReferencia(clientForm.frequencia, clientForm.semanaReferencia) && <>Este cliente: {rotuloSemanaReferencia(clientForm.frequencia, clientForm.semanaReferencia)}.</>}</p></div>{/* ===== BLOCO 71: TIPO DO CLIENTE — SÓ nas rotas liberadas (Rota 03 Edipo Pena / Rota 04 Gil Pantoja). Outras rotas: a opção nem aparece e o cliente é sempre NORMAL. ===== */}{podeClienteEspecialGB(clientForm.rota || availableRoutes[0] || 'ROTA_01') ? (<div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 space-y-2"><p className="text-[9px] font-black text-amber-600 uppercase tracking-widest flex items-center gap-1"><i className="fa-solid fa-star"></i> Tipo do Cliente — Preços do PDV</p><div className="grid grid-cols-2 gap-2"><button type="button" onClick={() => setClientForm({...clientForm, clienteEspecialGb: false})} className={`py-3 rounded-2xl font-black text-[10px] uppercase tracking-wide border transition-all ${!clientForm.clienteEspecialGb ? 'bg-white border-blue-500 text-blue-600 shadow-sm' : 'bg-white border-gray-200 text-gray-400'}`}>Normal</button><button type="button" onClick={() => setClientForm({...clientForm, clienteEspecialGb: true})} className={`py-3 rounded-2xl font-black text-[10px] uppercase tracking-wide border transition-all flex items-center justify-center gap-1 ${clientForm.clienteEspecialGb ? 'bg-amber-500 border-amber-500 text-white shadow-md' : 'bg-white border-gray-200 text-gray-400'}`}><i className="fa-solid fa-star text-[9px]"></i> Especial GB</button></div><p className="text-[8px] font-bold text-amber-500 leading-snug">NORMAL: usa os preços de hoje do PDV (preço de venda / preço mínimo com o switch). ESPECIAL GB: recebe o PREÇO ESPECIAL GB cadastrado em cada produto do estoque principal — produto sem preço GB segue o preço normal. Opção disponível apenas nas rotas 03 (Edipo Pena) e 04 (Gil Pantoja).</p></div>) : clientForm.clienteEspecialGb ? (<p className="text-[8px] font-bold text-amber-600 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 leading-snug"><i className="fa-solid fa-circle-info mr-1"></i>Este cliente estava como ESPECIAL GB, mas esta rota não tem preço GB — ao salvar ele volta a NORMAL.</p>) : null}<button onClick={handlePinLocation} className="w-full bg-indigo-50 text-indigo-600 font-black py-3 rounded-2xl uppercase text-[10px] tracking-widest flex items-center justify-center gap-2 mb-2"><i className="fa-solid fa-location-dot"></i> Localização Atual</button>{/* ===== BLOCO 108: MODO CUPOM — cliente que "quer somente cupom" ===== */}<div className={`rounded-2xl p-4 space-y-2 border ${clientForm.modoCupom ? 'bg-violet-50 border-violet-200' : 'bg-gray-50 border-gray-100'}`}><p className="text-[9px] font-black uppercase tracking-widest flex items-center gap-1" style={{ color: clientForm.modoCupom ? '#7c3aed' : '#9ca3af' }}><i className="fa-solid fa-receipt"></i> Documento do Cliente — Modo Cupom</p><div className="grid grid-cols-2 gap-2"><button type="button" onClick={() => setClientForm({...clientForm, modoCupom: false})} className={`py-3 rounded-2xl font-black text-[10px] uppercase tracking-wide border transition-all ${!clientForm.modoCupom ? 'bg-white border-blue-500 text-blue-600 shadow-sm' : 'bg-white border-gray-200 text-gray-400'}`}>Nota normal</button><button type="button" onClick={() => setClientForm({...clientForm, modoCupom: true})} className={`py-3 rounded-2xl font-black text-[10px] uppercase tracking-wide border transition-all flex items-center justify-center gap-1 ${clientForm.modoCupom ? 'bg-violet-600 border-violet-600 text-white shadow-md' : 'bg-white border-gray-200 text-gray-400'}`}><i className="fa-solid fa-receipt text-[9px]"></i> Somente cupom</button></div><p className="text-[8px] font-bold text-gray-500 leading-snug">SOMENTE CUPOM: cliente recebe e paga o cupom normal; na mesma venda o app gera uma NFC-e ANÔNIMA com os produtos no PREÇO CUPOM (custo) — atrela a fiscal sem identificar o cliente. Precisa do modo ligado nas Configurações → ERP Fiscal.</p></div><button onClick={handleSaveClient} className="w-full bg-blue-600 text-white font-black py-4 rounded-2xl shadow-xl active:scale-95 uppercase text-xs mt-4 tracking-widest">Salvar Cliente</button><button onClick={() => setShowClientModal(null)} className="w-full py-2 text-gray-400 font-bold text-[9px] uppercase text-center">Cancelar</button></div></div></div>
        );
      })()}

      {showProductModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-[200] flex items-center justify-center p-3 sm:p-6"><div className="bg-white w-full max-w-md rounded-[2rem] p-5 sm:p-8 shadow-2xl overflow-y-auto max-h-[90dvh]"><h3 className="font-black text-gray-800 uppercase text-sm mb-6 text-center">{showProductModal === 'NEW' ? 'Novo Produto' : 'Editar Produto'}</h3><div className="space-y-4">
        {/* ===== BLOCO 1: DADOS FISCAIS (NO TOPO — EAN preenche o produto, igual CNPJ do cliente) ===== */}
        <div className="bg-indigo-50 border border-indigo-100 rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap"><p className="text-[9px] font-black text-indigo-600 uppercase tracking-widest flex items-center gap-1"><i className="fa-solid fa-file-invoice"></i> Dados Fiscais (NF-e / NFC-e)</p>{/* BLOCO 133: termômetro fiscal do produto — NCM+CFOP preenchidos = nota sai sem rejeição */}
          {(pForm.ncm || '').replace(/\D/g, '').length >= 4 && (pForm.cfop || '').replace(/\D/g, '').length >= 4 ? <span className="text-[8px] font-black text-emerald-700 bg-emerald-100 border border-emerald-200 px-2 py-1 rounded-lg uppercase whitespace-nowrap"><i className="fa-solid fa-circle-check mr-1"></i>Fiscal OK</span> : <span className="text-[8px] font-black text-amber-700 bg-amber-100 border border-amber-200 px-2 py-1 rounded-lg uppercase whitespace-nowrap"><i className="fa-solid fa-triangle-exclamation mr-1"></i>Complete NCM/CFOP</span>}</div>
        {/* ===== BLOCO 145: CÓDIGO INTERNO DO PRODUTO — o código que APARECE NA NF (não é o EAN) ===== */}
          <div className="space-y-1">
            <label className="text-[9px] font-black text-blue-600 uppercase ml-1">Código do Produto (aparece na NF) — código INTERNO, não é o EAN</label>
            <input value={pForm.codigo} onChange={e => setPForm({...pForm, codigo: e.target.value})} placeholder="Ex: 001, DM-125, PROD-78" className="w-full p-4 bg-white border rounded-2xl font-bold text-base min-w-0" />
            <p className="text-[8px] font-bold text-blue-400 leading-snug">Este código sai no campo codigo_produto da NF-e/NFC-e. Vazio = o app usa o prefixo do id (legado).</p>
          </div>
          <div className="space-y-1">
            <label className="text-[9px] font-black text-gray-400 uppercase ml-1">EAN / Código de Barras</label>
            <input value={pForm.ean} onChange={e => handleEanChange(e.target.value)} placeholder="Digite ou escaneie — ex: 7894900011517" inputMode="numeric" className="w-full p-4 bg-white border rounded-2xl font-bold text-base min-w-0 tracking-widest" />
            {eanBusca.msg && <p className={`text-[9px] font-bold leading-snug ${eanBusca.loading ? 'text-gray-500' : eanBusca.ok ? 'text-green-600' : 'text-amber-600'}`}>{eanBusca.msg}</p>}
          </div>
          <div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">NCM *</label><input value={pForm.ncm} onChange={e => setPForm({...pForm, ncm: e.target.value})} placeholder="21069090" inputMode="numeric" className="w-full p-4 bg-white border rounded-2xl font-bold text-base min-w-0" /></div>
          <div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">CFOP *</label><input value={pForm.cfop} onChange={e => setPForm({...pForm, cfop: e.target.value})} placeholder="5102" inputMode="numeric" className="w-full p-4 bg-white border rounded-2xl font-bold text-base min-w-0" /></div>
          <div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">CEST (se houver ST)</label><input value={pForm.cest} onChange={e => setPForm({...pForm, cest: e.target.value})} placeholder="Ex: 12.001.00" className="w-full p-4 bg-white border rounded-2xl font-bold text-base min-w-0" /></div>
          <div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Unidade</label><select value={pForm.unidade} onChange={e => setPForm({...pForm, unidade: e.target.value})} className="w-full p-4 bg-white border rounded-2xl font-bold text-base min-w-0">{['UN','KG','LT','PC','CX','FD','MT','GR','ML'].map(u => (<option key={u} value={u}>{u}</option>))}</select></div>
          <div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Origem</label><select value={pForm.origem} onChange={e => setPForm({...pForm, origem: e.target.value})} className="w-full p-4 bg-white border rounded-2xl font-bold text-base min-w-0"><option value="0">0 — Nacional</option><option value="1">1 — Estr. (imp. direta)</option><option value="2">2 — Estr. (merc. interno)</option><option value="3">3 — Nac. imp. &lt; 40%</option><option value="7">7 — Nac. sem imp.</option></select></div>
          <p className="text-[8px] font-bold text-indigo-400 leading-snug">* NCM e CFOP são os principais para a nota sair sem rejeição. Complete o EAN: nome e unidade são buscados automaticamente (igual o CNPJ do cliente) — quando a base brasileira tiver, o NCM também.</p>
        </div>
        <div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Foto do produto (URL) — aparece no catalogo do portal</label><input value={pForm.imagem} onChange={e => setPForm({...pForm, imagem: e.target.value})} placeholder="https://... (cole o link da foto)" className="w-full p-4 bg-gray-50 border rounded-2xl font-bold min-w-0" />{pForm.imagem && (<img src={pForm.imagem} alt="Prévia da foto do produto" className="mt-1 max-h-40 max-w-full rounded-xl border border-gray-100 object-contain" onError={(e) => { e.currentTarget.style.display = 'none'; }} />)}</div>
        <div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Unidades por caixa (atacado) — vazio = vende solto</label><input type="number" min="1" value={pForm.caixa} onChange={e => setPForm({...pForm, caixa: e.target.value})} placeholder="Ex: 12 (cliente compra CAIXAS de 12)" className="w-full p-4 bg-gray-50 border rounded-2xl font-bold min-w-0" /></div>
        <div className="space-y-1"><label className="text-[9px] font-black text-emerald-600 uppercase ml-1">Observação para o cliente — só aparece no catálogo do portal (não vai pro PDV)</label><textarea value={pForm.obs} onChange={e => setPForm({...pForm, obs: e.target.value})} rows={2} maxLength={300} placeholder="Ex.: promoção leve 3 pague 2, novo sabor, vencimento próximo..." className="w-full p-4 bg-gray-50 border rounded-2xl font-bold text-sm min-w-0 resize-none" /></div>
        <div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Nome do Produto</label><input value={pForm.nome} onChange={e => setPForm({...pForm, nome: e.target.value})} placeholder="Nome do Produto" className="w-full p-4 bg-gray-50 border rounded-2xl font-bold uppercase" /></div>
        <div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Categoria</label><select value={pForm.categoryId} onChange={e => setPForm({...pForm, categoryId: e.target.value, subcategoryId: ''})} className="w-full p-4 bg-gray-50 border rounded-2xl font-bold uppercase">{props.categories.map(cat => (<option key={cat.id} value={cat.id}>{cat.name}</option>))}</select></div>
        {pForm.categoryId && props.subcategories.filter(s => s.categoryId === pForm.categoryId).length > 0 && (
          <div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Subcategoria</label><select value={pForm.subcategoryId} onChange={e => setPForm({...pForm, subcategoryId: e.target.value})} className="w-full p-4 bg-gray-50 border rounded-2xl font-bold uppercase"><option value="">Nenhuma</option>{props.subcategories.filter(s => s.categoryId === pForm.categoryId).map(sub => (<option key={sub.id} value={sub.id}>{sub.name}</option>))}</select></div>
        )}
        <div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Custo R$</label><input type="number" value={pForm.custo} onChange={e => { const val = parseFloat(e.target.value) || 0; const venda = props.margemGlobalAtiva ? updatePriceFromMargin(val, props.margemGlobalValor) : parseFloat(pForm.venda) || 0; const margem = props.margemGlobalAtiva ? props.margemGlobalValor : updateMarginFromPrice(val, venda); setPForm({...pForm, custo: e.target.value, venda: venda.toFixed(2), margem: margem.toFixed(2)}); }} placeholder="0.00" className="w-full p-4 bg-gray-50 border rounded-2xl font-bold" /></div><div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Venda R$</label><input type="number" value={pForm.venda} onChange={e => { const val = parseFloat(e.target.value) || 0; const margem = updateMarginFromPrice(parseFloat(pForm.custo) || 0, val); setPForm({...pForm, margem: margem.toFixed(2), venda: e.target.value}); }} placeholder="0.00" className="w-full p-4 bg-gray-50 border rounded-2xl font-bold" /></div><div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Margem %</label><input type="number" value={pForm.margem} onChange={e => { const val = parseFloat(e.target.value) || 0; const venda = updatePriceFromMargin(parseFloat(pForm.custo) || 0, val); setPForm({...pForm, margem: e.target.value, venda: venda.toFixed(2)}); }} placeholder="0.00" className="w-full p-4 bg-gray-50 border rounded-2xl font-bold" /></div><div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Preço Mínimo R$</label><input type="number" value={pForm.precoMinimo} onChange={e => setPForm({...pForm, precoMinimo: e.target.value})} placeholder="0.00" className="w-full p-4 bg-gray-50 border rounded-2xl font-bold" /></div><div className="space-y-1"><label className="text-[9px] font-black text-amber-600 uppercase ml-1">Preço Especial GB R$ (0 = sem preço GB — cai no normal)</label><input type="number" value={pForm.precoEspecialGb} onChange={e => setPForm({...pForm, precoEspecialGb: e.target.value})} placeholder="0.00" className="w-full p-4 bg-amber-50 border border-amber-100 rounded-2xl font-bold" /></div><div className="space-y-1"><label className="text-[9px] font-black text-amber-600 uppercase ml-1">Código do Produto Especial GB (aparece na NF do cliente ESPECIAL GB)</label><input value={pForm.codigoEspecialGb} onChange={e => setPForm({...pForm, codigoEspecialGb: e.target.value})} placeholder="Ex: GB-001 (vazio = usa o código interno)" className="w-full p-4 bg-amber-50 border border-amber-100 rounded-2xl font-bold min-w-0 tracking-wide" /><p className="text-[8px] font-bold text-amber-500 leading-snug">Quando a nota for para um cliente ESPECIAL GB, este código sobe no lugar do código interno. Vazio = segue o código normal.</p></div><div className="space-y-1"><label className="text-[9px] font-black text-violet-600 uppercase ml-1">Preço Cupom R$ (NFC anônima do modo cupom — 0 = sai no custo)</label><input type="number" value={pForm.precoCupom} onChange={e => setPForm({...pForm, precoCupom: e.target.value})} placeholder="0.00" className="w-full p-4 bg-violet-50 border border-violet-100 rounded-2xl font-bold" /></div><div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Comissão Pronta Entrega % (vazio = 10%)</label><input type="number" value={pForm.comissao} onChange={e => setPForm({...pForm, comissao: e.target.value})} placeholder="10" className="w-full p-4 bg-gray-50 border rounded-2xl font-bold" /></div><div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Comissão Pré-Venda % (vazio = 5%)</label><input type="number" value={pForm.comissaoPv} onChange={e => setPForm({...pForm, comissaoPv: e.target.value})} placeholder="5" className="w-full p-4 bg-gray-50 border rounded-2xl font-bold" /></div><div className="space-y-1"><label className="text-[9px] font-black text-blue-600 uppercase ml-1">Estoque Central</label><input type="number" value={pForm.estoquePrincipal} onChange={e => setPForm({...pForm, estoquePrincipal: e.target.value})} placeholder="0" className="w-full p-4 bg-blue-50 border border-blue-100 rounded-2xl font-bold" /></div><p className="text-[8px] font-bold text-blue-400 leading-snug">BLOCO 217 (regra do dono): existe UM só saldo — o ESTOQUE CENTRAL acima. Ele abastece a VAN (pronta entrega) e o próprio CENTRAL (pré-venda). As antigas caixas do estoque 1 (NF) e 2 (cupom) e seus contadores foram removidos do sistema.</p>
        <div className="flex items-center gap-2 py-2"><input type="checkbox" id="prod_ativo" checked={pForm.ativo} onChange={e => setPForm({...pForm, ativo: e.target.checked})} className="w-5 h-5" /><label htmlFor="prod_ativo" className="text-xs font-bold text-gray-700 uppercase">Produto Ativo</label></div><button onClick={handleSaveProduct} className="w-full bg-blue-600 text-white font-black py-4 rounded-2xl shadow-xl active:scale-95 uppercase text-xs mt-4 tracking-widest">Salvar Produto</button><button onClick={() => setShowProductModal(null)} className="w-full py-2 text-gray-400 font-bold text-[9px] uppercase text-center">Cancelar</button></div></div></div>
      )}

      {showEntryModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-[200] flex items-center justify-center p-6"><div className="bg-white w-full max-w-xs rounded-3xl p-8 shadow-2xl text-center"><h3 className="font-black text-gray-800 uppercase text-sm mb-4">Entrada de Estoque</h3><p className="text-xs text-gray-400 font-bold uppercase mb-4">{showEntryModal.nome}</p><div className="space-y-4 text-left">
          {/* BLOCO 75/217: acabou a pergunta COM NF / SEM NF — toda entrada entra no ESTOQUE CENTRAL, que abastece a van e o próprio central */}
          <div className="rounded-2xl bg-blue-50 border border-blue-100 px-3 py-2 text-[8px] font-bold text-blue-500 leading-snug uppercase text-center">Estoque Central — a mercadoria entra toda aqui; daqui abastece a VAN (pronta entrega) e o próprio CENTRAL (pré-venda)</div>
          <div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Quantidade</label><input type="number" value={entryForm.qtd} onChange={e => setEntryForm({...entryForm, qtd: e.target.value})} placeholder="0" className="w-full p-4 bg-gray-50 border rounded-2xl font-bold text-center" /></div><div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Custo Unitário R$</label><input type="number" value={entryForm.custo} onChange={e => setEntryForm({...entryForm, custo: e.target.value})} placeholder="0.00" className="w-full p-4 bg-gray-50 border rounded-2xl font-bold text-center" /></div>
          {/* BLOCO 81: o dono perguntou se o + calcula o preço médio — agora a conta aparece NA HORA, antes de confirmar */}
          {(parseInt(entryForm.qtd) > 0) && (parseFloat(entryForm.custo) > 0) && (() => {
            const qP = parseInt(entryForm.qtd) || 0; const cP = parseFloat(entryForm.custo) || 0;
            const estP = showEntryModal.estoquePrincipal || 0; const cusP = showEntryModal.precoCusto || 0;
            const novoTot = estP + qP; const novoCus = novoTot > 0 ? ((Math.max(0, estP) * cusP) + (qP * cP)) / novoTot : cP;
            return (
              <div className="rounded-2xl bg-emerald-50 border border-emerald-100 px-3 py-2.5 text-center">
                <p className="text-[8px] font-black text-emerald-600 uppercase tracking-wide"><i className="fa-solid fa-scale-balanced mr-1"></i>Preço médio que vai ficar</p>
                <p className="text-lg font-black text-emerald-700 tracking-tight">R$ {novoCus.toFixed(2)} <span className="text-[9px] font-bold text-gray-400">(antes R$ {cusP.toFixed(2)})</span></p>
                <p className="text-[8px] font-bold text-gray-400 uppercase leading-snug">({estP} un × R$ {cusP.toFixed(2)}) + ({qP} un × R$ {cP.toFixed(2)}) ÷ {novoTot} un · Estoque Total: {novoTot} un</p>
              </div>
            );
          })()}
          <button onClick={() => { const q = parseInt(entryForm.qtd) || 0; const c = parseFloat(entryForm.custo) || 0; if (q <= 0 || c <= 0) { showToast("Valores inválidos", "error"); return; } const estA = showEntryModal.estoquePrincipal || 0; const cusA = showEntryModal.precoCusto || 0; const nEst = estA + q; const nCus = ((Math.max(0, estA) * cusA) + (q * c)) / nEst; const nVen = props.margemGlobalAtiva ? updatePriceFromMargin(nCus, props.margemGlobalValor) : showEntryModal.precoVenda;
          // BLOCO 75 (ESTOQUE TOTAL): entrada unica — soma no Estoque Total
          props.updateProduct(showEntryModal.id, { estoquePrincipal: nEst, precoCusto: Number(nCus.toFixed(2)), precoVenda: Number(nVen.toFixed(2)) });
          setShowEntryModal(null); setEntryForm({ qtd: '', custo: '' }); showToast(`Entrada registrada! Custo médio: R$ ${nCus.toFixed(2)} · Estoque Total: ${nEst} un`); }} className="w-full bg-emerald-600 text-white font-black py-4 rounded-2xl shadow-lg active:scale-95 uppercase text-xs tracking-widest">Confirmar Entrada</button><button onClick={() => { setShowEntryModal(null); setEntryForm({ qtd: '', custo: '' }); }} className="w-full py-2 text-gray-400 font-bold text-[9px] uppercase text-center">Cancelar</button></div></div></div>
      )}

      {showReceiveModal && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[200] flex items-center justify-center p-6">
          <div className="bg-white w-full max-w-xs rounded-3xl p-8 shadow-2xl text-center">
            {/* BLOCO 203 (pedido do dono): emoji de processando enquanto grava no banco */}
            {processandoRecebimento ? (
              <div className="py-6" role="status" aria-live="polite">
                <span className="inline-block text-5xl animate-bounce" aria-hidden="true">⏳</span>
                <h3 className="font-black text-gray-800 uppercase text-sm mt-4">Processando recebimento...</h3>
                <p className="text-[10px] font-bold text-gray-400 uppercase mt-2 leading-snug">Gravando no banco — não feche o app</p>
              </div>
            ) : (
              <>
            <h3 className="font-black text-gray-800 uppercase text-sm mb-2">Receber Pagamento</h3>
            <p className="text-xs text-gray-400 font-bold uppercase mb-1">{nomeClienteDe(showReceiveModal.clientId)}</p>
            <p className="text-xl font-black text-gray-800 mb-4">R$ {showReceiveModal.valorTotal?.toFixed(2)}</p>
            <div className="space-y-4 text-left">
              <div className="space-y-1">
                <label className="text-[9px] font-black text-gray-400 uppercase ml-1">Valor a Receber R$</label>
                <input type="number" value={valorRecebidoParcial} onChange={e => setValorRecebidoParcial(e.target.value)} placeholder="0.00" className="w-full p-4 bg-gray-50 border rounded-2xl font-bold text-center" />
              </div>
              {/* BLOCO 124 (regra do dono): a prazo é TODA BOLETO — recebe como
                  BOLETO (fecha o saldo, não vira metodo da venda, não entra no
                  caixa). Dinheiro/Pix para quem paga na mão, Depósito para conta. */}
              {/* BLOCO 203 (pedido do dono): clicar num método NÃO baixa direto —
                  mostra a pergunta "Realmente quer receber?" antes de gravar. */}
              {metodoConfirmar ? (
                <div className="bg-emerald-50 border border-emerald-100 rounded-2xl p-4 text-center space-y-3">
                  <p className="text-[11px] font-black text-gray-800 uppercase leading-snug">Realmente quer receber R$ {(parseFloat(valorRecebidoParcial) || 0).toFixed(2)} como {metodoConfirmar}?</p>
                  <div className="flex gap-2">
                    <button onClick={handleConfirmReceive} className="flex-1 bg-emerald-600 text-white py-3 rounded-xl font-black text-[9px] uppercase active:scale-95 shadow-sm">Sim, receber</button>
                    <button onClick={() => setMetodoConfirmar(null)} className="flex-1 bg-white border border-gray-200 text-gray-500 py-3 rounded-xl font-black text-[9px] uppercase active:scale-95">Voltar</button>
                  </div>
                </div>
              ) : (
              <div className="grid grid-cols-2 gap-2">
                <button onClick={() => pedirConfirmacaoRecebimento('DINHEIRO')} className="bg-emerald-600 text-white py-3 rounded-xl font-black text-[9px] uppercase active:scale-95">Dinheiro</button>
                <button onClick={() => pedirConfirmacaoRecebimento('PIX')} className="bg-blue-600 text-white py-3 rounded-xl font-black text-[9px] uppercase active:scale-95">Pix</button>
                <button onClick={() => pedirConfirmacaoRecebimento('BOLETO')} className="bg-slate-600 text-white py-3 rounded-xl font-black text-[9px] uppercase active:scale-95">Boleto</button>
                <button onClick={() => pedirConfirmacaoRecebimento('DEPOSITO')} className="bg-purple-600 text-white py-3 rounded-xl font-black text-[9px] uppercase active:scale-95">Deposito</button>
              </div>
              )}
              <button onClick={() => { setShowReceiveModal(null); setMetodoConfirmar(null); }} className="w-full py-2 text-gray-400 font-bold uppercase text-[10px]">Cancelar</button>
            </div>
              </>
            )}
          </div>
        </div>
      )}

      {showConfirmSync && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-[200] flex items-center justify-center p-6"><div className="bg-white w-full max-w-xs rounded-3xl p-8 text-center shadow-2xl"><h3 className="font-black text-gray-800 text-lg mb-4">Enviar Pendente?</h3><p className="text-sm text-gray-500 mb-6 font-medium uppercase">Deseja enviar esta carga como pendente?</p><div className="flex flex-col gap-2"><button onClick={handleSync} className="w-full bg-blue-600 text-white font-black py-4 rounded-2xl shadow-lg active:scale-95 uppercase text-xs tracking-widest">Sim, Enviar</button><button onClick={() => setShowConfirmSync(false)} className="w-full py-3 text-gray-400 font-bold uppercase text-[10px] tracking-widest">Cancelar</button></div></div></div>
      )}

      {showConfirmApply && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-[200] flex items-center justify-center p-6"><div className="bg-white w-full max-w-xs rounded-3xl p-8 text-center shadow-2xl"><h3 className="font-black text-gray-800 text-lg mb-4">Aplicar Carga?</h3><p className="text-sm text-gray-500 mb-6 font-medium uppercase">Isso atualizará o estoque imediatamente.</p><div className="flex flex-col gap-2"><button onClick={handleApply} className="w-full bg-emerald-600 text-white font-black py-4 rounded-2xl shadow-lg active:scale-95 uppercase text-xs tracking-widest">Sim, Aplicar</button><button onClick={() => setShowConfirmApply(false)} className="w-full py-3 text-gray-400 font-bold uppercase text-[10px] tracking-widest">Cancelar</button></div></div></div>
      )}

      {/* ================================================================
          BLOCO 237 — APÓS APLICAR COM ACRÉSCIMO: "clicar em carregar tem
          que gerar a nf com as quantidades anotadas". A carga entra na van
          e o sistema PERGUNTA se emite já a NF-e de remessa — que sai
          SOMENTE com as unidades novas, com placa + porte + requerimento.
          ================================================================ */}
      {showRemessaAposCarga && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-[210] flex items-center justify-center p-6">
          <div className="bg-white w-full max-w-xs rounded-3xl p-8 text-center shadow-2xl">
            <span className="w-14 h-14 rounded-2xl bg-violet-50 text-violet-600 flex items-center justify-center mx-auto mb-3"><i className="fa-solid fa-file-export text-xl"></i></span>
            <h3 className="font-black text-gray-800 text-base mb-1 uppercase">Carga aplicada</h3>
            <p className="text-xs text-gray-500 font-bold mb-2">+{showRemessaAposCarga.unidades} un. novas na van</p>
            {/* BLOCO 245: o dono pediu "me mostre quando adiciono carga que
                aquele item ainda nao tem nf" — lista por item o que ficou sem
                cobertura de remessa (a NF nova sai só com eles). */}
            {(showRemessaAposCarga.semNota || []).length > 0 && (
              <div className="bg-rose-50 border border-rose-200 rounded-2xl p-3 mb-3 text-left space-y-1">
                <p className="text-[8.5px] font-black text-rose-700 uppercase leading-snug"><i className="fa-solid fa-file-circle-exclamation mr-1"></i>Itens que ficaram SEM NF-e:</p>
                {showRemessaAposCarga.semNota.map(i => (
                  <p key={i.nome} className="text-[9px] font-black text-rose-700 leading-snug flex items-center justify-between gap-2">
                    <span className="truncate">{i.nome}</span>
                    <span className="shrink-0 bg-rose-100 border border-rose-200 rounded-md px-1.5 py-0.5">{i.unidades} un.</span>
                  </p>
                ))}
                <p className="text-[7.5px] font-bold text-rose-500 leading-snug pt-0.5">Gere a remessa para essas unidades saírem com nota (carga nova = nota nova = porte novo).</p>
              </div>
            )}
            <p className="text-[10px] text-gray-400 font-bold mb-5 leading-snug">Gerar a NF-e de remessa agora? A nota sai SOMENTE com as unidades novas (CFOP 5949, sem pagamento), já com placa, Documento de Porte e Requerimento. Devolução do remanescente em até 14 dias.</p>
            <div className="flex flex-col gap-2">
              <button onClick={() => { setShowRemessaAposCarga(null); void gerarRemessaCarga(); }} className="w-full bg-violet-600 text-white font-black py-4 rounded-2xl shadow-lg active:scale-95 uppercase text-xs tracking-widest">Gerar NF-e agora</button>
              <button onClick={() => setShowRemessaAposCarga(null)} className="w-full py-3 text-gray-400 font-bold uppercase text-[10px] tracking-widest">Depois</button>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================
          BLOCO 215 — MODAL DEVOLVER CARGA: remessa − vendas da jornada =
          devolve (editável item a item). Confirmação emite a NF-e de
          ENTRADA (CFOP 1949) referenciando a remessa, devolve o estoque
          à casa e encerra a jornada. Rejeição da SEFAZ não move estoque.
          ================================================================ */}
      {showDevolverCarga && fiscalCarga && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[250] flex items-end sm:items-center justify-center p-4" onClick={() => busyFiscal || setShowDevolverCarga(false)}>
          <div className="bg-white w-full max-w-md rounded-t-[2rem] sm:rounded-[2rem] max-h-[90dvh] overflow-y-auto flex flex-col shadow-2xl animate-in slide-in-from-bottom duration-300 pb-[calc(0.5rem+env(safe-area-inset-bottom))]" onClick={e => e.stopPropagation()}>
            <div className="bg-gradient-to-br from-rose-600 to-rose-500 p-5">
              <h3 className="font-black text-white text-sm uppercase">Devolver Carga</h3>
              <p className="text-white/70 text-[9px] font-bold mt-1 uppercase">{fiscalCarga.vendedorNome || 'Vendedor'} · NF-e de entrada CFOP 1949 + estoque</p>
            </div>
            <div className="p-4 space-y-2">
              {(fiscalCarga.propostaDevolucao || []).length === 0 ? (
                <p className="text-[10px] font-bold text-gray-500 text-center py-6">Sem remessa ativa — a devolução será SÓ mecânica (estoque volta, sem documento fiscal).</p>
              ) : (
                <>
                  <p className="text-[8px] font-bold text-gray-400 leading-snug px-1">Remessa − vendas da jornada = devolve. Ajuste a quantidade quando a rota vendeu algo fora do app.</p>
                  <div className="space-y-1.5 max-h-72 overflow-y-auto">
                    {(fiscalCarga.propostaDevolucao || []).map(p => {
                      const dev = devolveEdits[p.produtoId] ?? p.devolve;
                      return (
                        <div key={p.produtoId} className="bg-gray-50 border border-gray-100 rounded-2xl p-2.5 space-y-1">
                          <div className="flex items-center gap-2">
                            <div className="flex-1 min-w-0">
                              <p className="text-[10px] font-black text-gray-800 uppercase truncate">{p.nome}</p>
                              <p className="text-[8px] font-bold text-gray-400">carregado {p.carregado} · vendido {p.vendido} · {p.valorUnitario > 0 ? `R$ ${p.valorUnitario.toFixed(2)}` : 'sem preço'}</p>
                            </div>
                            <input type="number" min={0} max={p.carregado} value={dev}
                              onChange={e => setDevolveEdits({ ...devolveEdits, [p.produtoId]: Math.max(0, Math.min(p.carregado, Math.floor(Number(e.target.value) || 0))) })}
                              className="w-16 text-center py-2 bg-white border border-gray-200 rounded-xl text-xs font-black outline-none" />
                          </div>
                          {/* BLOCO 216: de qual remessa saem as caixas devolvidas */}
                          {(p.porRemessa || []).length > 1 && (
                            <div className="flex flex-wrap gap-1 pt-0.5">
                              {(p.porRemessa || []).map(pr => (
                                <span key={pr.id} className="text-[7px] font-black uppercase bg-white border border-violet-200 text-violet-700 rounded-md px-1.5 py-0.5">
                                  {pr.numero ? `NF ${pr.numero}` : pr.ref.slice(-8)}: {pr.qtd} un.
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <p className="text-[9px] font-bold text-gray-500 px-1 pt-1">
                    Devolve <b>{(fiscalCarga.propostaDevolucao || []).reduce((a, p) => a + (devolveEdits[p.produtoId] ?? p.devolve), 0)}</b> un. · NF-e de entrada 1949 referencia a remessa.
                  </p>
                </>
              )}
              {/* BLOCO 245 — prazo de devolução dentro do modal (última olhada
                  antes de confirmar): vencido => vermelho; faltando <= 3 => âmbar. */}
              {(() => {
                const pz = fiscalCarga?.prazoDevolucao;
                if (!pz) return null;
                const fmtD = (iso: string) => { const d = new Date(iso); return isNaN(d.getTime()) ? '—' : d.toLocaleDateString('pt-BR'); };
                if (pz.vencida) return (
                  <p className="text-[9px] font-black text-rose-700 bg-rose-50 border border-rose-300 rounded-xl p-2.5 leading-snug"><i className="fa-solid fa-triangle-exclamation mr-1"></i>DEVOLUÇÃO FORA DO PRAZO: limite era {fmtD(pz.dataLimite)} ({pz.diasVencida} dia(s) vencido(s)). Devolva AGORA e gere NOVA remessa para a carga que seguir na van.</p>
                );
                if (pz.diasRestantes <= 3) return (
                  <p className="text-[9px] font-black text-amber-700 bg-amber-50 border border-amber-300 rounded-xl p-2.5 leading-snug"><i className="fa-solid fa-hourglass-half mr-1"></i>Prazo: devolver até {fmtD(pz.dataLimite)} ({pz.diasRestantes === 0 ? 'ÚLTIMO DIA' : `faltam ${pz.diasRestantes} dia(s)`}).</p>
                );
                return (
                  <p className="text-[8.5px] font-bold text-gray-500 px-1 leading-snug"><i className="fa-regular fa-calendar-check mr-1 text-emerald-600"></i>Prazo de devolução: até {fmtD(pz.dataLimite)} (14 dias da NF mais antiga).</p>
                );
              })()}
              <button onClick={devolverCargaAutomatico} disabled={busyFiscal}
                className={`w-full font-black py-4 rounded-2xl shadow-lg active:scale-95 uppercase text-xs tracking-widest flex items-center justify-center gap-2 ${busyFiscal ? 'bg-gray-100 text-gray-300' : 'bg-rose-600 text-white'}`}>
                <i className={`fa-solid ${busyFiscal ? 'fa-spinner fa-spin' : 'fa-rotate-left'}`}></i>
                {busyFiscal ? 'Processando devolução...' : 'Confirmar Devolução'}
              </button>
              <button onClick={() => setShowDevolverCarga(false)} disabled={busyFiscal} className="w-full py-2.5 text-gray-400 font-bold uppercase text-[10px] tracking-widest">Cancelar</button>
            </div>
          </div>
        </div>
      )}

      {payoutVendedor && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-[200] flex items-center justify-center p-6"><div className="bg-white w-full max-w-xs rounded-3xl p-8 shadow-2xl text-center"><h3 className="font-black text-gray-800 uppercase text-sm mb-1">Liberar Comissão</h3><p className="text-xs text-gray-400 font-bold uppercase mb-3">{payoutVendedor.nome}</p>{(() => { const s = getVendedorStats(payoutVendedor.id); return <div className="bg-emerald-50 rounded-2xl p-3 mb-4"><p className="text-[9px] font-black text-emerald-500 uppercase">A pagar agora</p><p className="text-xl font-black text-emerald-700">R$ {s.comissaoAPagar.toFixed(2)}</p>{s.totalDespesas > 0 && <p className="text-[8px] font-bold text-emerald-400 uppercase">descontando despesas R$ {s.totalDespesas.toFixed(2)}</p>}</div>; })()}<div className="space-y-4 text-left"><div className="flex gap-2 mb-4"><button onClick={() => setPayoutType('TOTAL')} className={`flex-1 py-2.5 rounded-xl text-[10px] font-black uppercase ${payoutType === 'TOTAL' ? 'bg-emerald-600 text-white' : 'bg-gray-100 text-gray-400'}`}>Liberar tudo</button><button onClick={() => setPayoutType('PARCIAL')} className={`flex-1 py-2.5 rounded-xl text-[10px] font-black uppercase ${payoutType === 'PARCIAL' ? 'bg-emerald-600 text-white' : 'bg-gray-100 text-gray-400'}`}>Valor específico</button></div>{payoutType === 'PARCIAL' && (<div className="space-y-1"><label className="text-[9px] font-black text-gray-400 uppercase ml-1">Valor R$</label><input type="number" value={partialAmount} onChange={e => setPartialAmount(e.target.value)} placeholder="0.00" className="w-full p-4 bg-gray-50 border rounded-2xl font-bold text-center" /></div>)}<button onClick={handleConfirmPayout} className="w-full bg-emerald-600 text-white font-black py-4 rounded-2xl shadow-lg active:scale-95 uppercase text-xs tracking-widest">Liberar Comissão</button><button onClick={() => setPayoutVendedor(null)} className="w-full py-2 text-gray-400 font-bold text-[9px] uppercase text-center">Cancelar</button><p className="text-[8px] font-bold text-gray-300 uppercase text-center leading-relaxed">O vendedor recebe o aviso e confirma com o botão DAR RECIBO no app dele</p></div></div></div>
      )}

      {/* MODAL: Comprovante de Pagamento (Admin) */}
      {comprovanteModalSale && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[250] flex items-end sm:items-center justify-center p-4" onClick={() => setComprovanteModalSale(null)}>
          <div className="bg-white w-full max-w-md rounded-t-[2rem] sm:rounded-[2rem] max-h-[90dvh] overflow-y-auto flex flex-col shadow-2xl animate-in slide-in-from-bottom duration-300 pb-[calc(0.5rem+env(safe-area-inset-bottom))]" onClick={e => e.stopPropagation()}>
            <div className="bg-gradient-to-br from-amber-400 to-orange-500 p-5 flex items-center justify-between">
              <div>
                <h3 className="font-black text-white text-sm uppercase">Comprovante</h3>
                <p className="text-white/70 text-[9px] font-bold mt-1">{nomeClienteDe(comprovanteModalSale.clientId)}</p>
              </div>
              <button onClick={() => setComprovanteModalSale(null)} className="text-white/70 active:scale-90"><i className="fa-solid fa-xmark text-lg"></i></button>
            </div>
            <div className="p-5">
              {comprovantePreview ? (
                <img src={comprovantePreview} className="w-full max-h-[55dvh] object-contain rounded-2xl border border-gray-100" alt="Comprovante" />
              ) : (
                <button
                  onClick={() => comprovanteFileInputRef.current?.click()}
                  disabled={comprovanteUploading}
                  className="w-full bg-amber-50 border-2 border-dashed border-amber-300 rounded-2xl p-10 flex flex-col items-center gap-3 active:scale-95"
                >
                  {comprovanteUploading ? <i className="fa-solid fa-spinner fa-spin text-amber-500 text-2xl"></i> : <i className="fa-solid fa-camera text-amber-500 text-2xl"></i>}
                  <span className="text-[10px] font-black text-amber-700 uppercase">{comprovanteUploading ? 'Processando...' : 'Tirar Foto'}</span>
                </button>
              )}
              {comprovantePreview && (
                <div className="grid grid-cols-2 gap-2 mt-3">
                  <button onClick={() => handleComprovanteShare(comprovanteModalSale)} className="py-3 rounded-xl text-[9px] font-black uppercase bg-emerald-50 text-emerald-600 active:scale-95 flex items-center justify-center gap-1.5 border border-emerald-100">
                    <i className="fa-brands fa-whatsapp"></i>Compartilhar
                  </button>
                  <button onClick={() => { setComprovantePreview(null); setTimeout(() => comprovanteFileInputRef.current?.click(), 100); }} className="py-3 rounded-xl text-[9px] font-black uppercase bg-gray-100 text-gray-600 active:scale-95 flex items-center justify-center gap-1.5">
                    <i className="fa-solid fa-camera-rotate"></i>Refazer
                  </button>
                </div>
              )}
            </div>
            <div className="p-5 pt-0">
              <button onClick={() => setComprovanteModalSale(null)} className="w-full bg-gray-100 text-gray-500 font-black py-3 rounded-2xl active:scale-95 uppercase text-[10px]">Fechar</button>
            </div>
          </div>
          <input
            ref={comprovanteFileInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={e => {
              const f = e.target.files?.[0];
              if (f && comprovanteModalSale) handleComprovanteCapture(comprovanteModalSale.id, f);
              e.target.value = '';
            }}
          />
        </div>
      )}

      {/* MODAL: Foto da entrega (entregador) */}
      {fotoEntregaView && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[260] flex items-center justify-center p-4" onClick={() => setFotoEntregaView(null)}>
          <div className="bg-white w-full max-w-sm rounded-3xl shadow-2xl animate-in zoom-in-95 duration-200 overflow-hidden" onClick={e => e.stopPropagation()}>
            <div className="bg-gradient-to-br from-teal-500 to-emerald-600 p-5 text-center">
              <div className="w-12 h-12 bg-white/20 rounded-full flex items-center justify-center mx-auto mb-2">
                <i className="fa-solid fa-truck-fast text-white text-xl"></i>
              </div>
              <h3 className="font-black text-white text-sm uppercase">Foto da Entrega</h3>
              <p className="text-white/70 text-[9px] font-bold mt-1">{nomeClienteDe(fotoEntregaView.sale.clientId)}</p>
            </div>
            <div className="p-5">
              <img src={fotoEntregaView.url} className="w-full rounded-2xl border border-gray-100" alt="Foto da entrega" />
              <div className="grid grid-cols-2 gap-2 mt-3">
                <button onClick={() => shareImage(fotoEntregaView.url, `entrega_${fotoEntregaView.sale.id}.jpg`)} className="py-3 rounded-xl text-[9px] font-black uppercase bg-emerald-50 text-emerald-600 active:scale-95 flex items-center justify-center gap-1.5 border border-emerald-100">
                  <i className="fa-brands fa-whatsapp"></i>Compartilhar
                </button>
                <button onClick={() => setFotoEntregaView(null)} className="py-3 rounded-xl text-[9px] font-black uppercase bg-gray-100 text-gray-600 active:scale-95 flex items-center justify-center gap-1.5">
                  <i className="fa-solid fa-xmark"></i>Fechar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'SETTINGS' && (
        <div className="space-y-4">
          <div className="px-2"><h2 className="text-2xl font-black text-gray-800 tracking-tight">Configuracoes</h2></div>

          {/* BLOCO 167 (dono: "arrume isso cada um dentro da sua aba correspondente"):
              SUB-ABAS — Geral (empresa/marca) · Pix/Pagamentos · Sistema & Preços · Integrações */}
          <div className="px-2">
            <div className="grid grid-cols-4 gap-1 bg-white rounded-2xl border border-gray-100 shadow-sm p-1.5">
              {([
                { k: 'GERAL', icon: 'fa-building', label: 'Geral' },
                { k: 'PAGAMENTOS', icon: 'fa-qrcode', label: 'Pix/Pagto' },
                { k: 'SISTEMA', icon: 'fa-wand-magic-sparkles', label: 'Sistema' },
                { k: 'INTEGRACOES', icon: 'fa-plug', label: 'Integracoes' },
              ] as const).map(t => (
                <button key={t.k} onClick={() => setSettingsTab(t.k)} aria-pressed={settingsTab === t.k}
                  className={`py-2.5 rounded-xl text-[8px] font-black uppercase tracking-wide flex flex-col items-center gap-1 active:scale-95 transition-colors ${settingsTab === t.k ? 'bg-emerald-600 text-white shadow-sm' : 'text-gray-400 bg-gray-50'}`}>
                  <i className={`fa-solid ${t.icon} text-xs`}></i>{t.label}
                </button>
              ))}
            </div>
          </div>

          {/* ===== SUB-ABA GERAL — dados da empresa, logo e marca ===== */}
          {settingsTab === 'GERAL' && (
            <>
          <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-sm mx-2 space-y-4">
            <h3 className="font-black text-gray-800 uppercase text-xs tracking-wider"><i className="fa-solid fa-building text-blue-600 mr-2"></i>Dados da Empresa</h3>
            <div className="space-y-3">
              <div><label className="text-[9px] font-black text-gray-400 uppercase block mb-1">Nome da Empresa</label><input value={props.companyName} onChange={e => props.setCompanyName(e.target.value)} className="w-full p-3 bg-gray-50 border border-gray-100 rounded-xl text-sm font-bold uppercase outline-none focus:ring-2 focus:ring-blue-100" /></div>
              <div><label className="text-[9px] font-black text-gray-400 uppercase block mb-1">CNPJ</label><input value={props.companyCnpj} onChange={e => props.setCompanyCnpj(e.target.value)} placeholder="00.000.000/0000-00" className="w-full p-3 bg-gray-50 border border-gray-100 rounded-xl text-sm font-bold uppercase outline-none focus:ring-2 focus:ring-blue-100" /></div>
            </div>
          </div>

          <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-sm mx-2 space-y-4">
            <h3 className="font-black text-gray-800 uppercase text-xs tracking-wider"><i className="fa-solid fa-image text-purple-600 mr-2"></i>Logo e Marca</h3>
            <div className="flex items-center gap-4">
              <div className="w-20 h-20 bg-gray-100 rounded-2xl overflow-hidden flex items-center justify-center border-2 border-dashed border-gray-200 flex-shrink-0">{props.logo ? <img src={props.logo} className="w-full h-full object-cover" /> : <i className="fa-solid fa-image text-gray-300 text-2xl"></i>}</div>
              <div className="flex-1 space-y-2">
                <button onClick={() => logoInputRef.current?.click()} className="w-full py-2.5 rounded-xl text-[10px] font-black uppercase bg-blue-50 text-blue-600 active:scale-95 flex items-center justify-center gap-1.5 border border-blue-100"><i className="fa-solid fa-upload"></i>Enviar Logo</button>
                {props.logo && <button onClick={() => { setConfirmAction({ title: 'Remover Logo', message: 'Deseja remover a logo atual?', icon: 'fa-solid fa-trash-can', iconColor: 'text-rose-400', type: 'danger', onConfirm: () => { setConfirmAction(null); props.setLogo(null); } }); }} className="w-full py-2 rounded-xl text-[9px] font-black uppercase bg-rose-50 text-rose-500 active:scale-95 border border-rose-100">Remover</button>}
              </div>
            </div>
            <input ref={logoInputRef} type="file" accept="image/*" className="hidden" onChange={handleLogoUpload} />
          </div>
            </>
          )}

          {/* ===== SUB-ABA PAGAMENTOS — Pix / QR codes / chave do recebimento ===== */}
          {settingsTab === 'PAGAMENTOS' && (
            <>
          <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-sm mx-2 space-y-4">
            <h3 className="font-black text-gray-800 uppercase text-xs tracking-wider"><i className="fa-solid fa-qrcode text-teal-600 mr-2"></i>Pix / QR Code</h3>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <label className="text-[9px] font-black text-gray-400 uppercase">Chave Pix 1</label>
                <input value={props.pix1Name} onChange={e => props.setPix1Name(e.target.value)} placeholder="Nome" className="w-full p-3 bg-gray-50 border border-gray-100 rounded-xl text-[11px] font-bold uppercase outline-none" />
                <button onClick={() => pix1InputRef.current?.click()} className="w-full py-2 rounded-xl text-[9px] font-black uppercase bg-teal-50 text-teal-600 active:scale-95 border border-teal-100 flex items-center justify-center gap-1"><i className="fa-solid fa-camera"></i>QR Code</button>
                {props.pix1Code && <div className="w-full h-16 bg-gray-50 rounded-xl overflow-hidden border border-gray-100"><img src={props.pix1Code} className="w-full h-full object-contain" /></div>}
              </div>
              <div className="space-y-2">
                <label className="text-[9px] font-black text-gray-400 uppercase">Chave Pix 2</label>
                <input value={props.pix2Name} onChange={e => props.setPix2Name(e.target.value)} placeholder="Nome" className="w-full p-3 bg-gray-50 border border-gray-100 rounded-xl text-[11px] font-bold uppercase outline-none" />
                <button onClick={() => pix2InputRef.current?.click()} className="w-full py-2 rounded-xl text-[9px] font-black uppercase bg-teal-50 text-teal-600 active:scale-95 border border-teal-100 flex items-center justify-center gap-1"><i className="fa-solid fa-camera"></i>QR Code</button>
                {props.pix2Code && <div className="w-full h-16 bg-gray-50 rounded-xl overflow-hidden border border-gray-100"><img src={props.pix2Code} className="w-full h-full object-contain" /></div>}
              </div>
            </div>
            <input ref={pix1InputRef} type="file" accept="image/*" className="hidden" onChange={e => handlePixUpload(e, 1)} />
            <input ref={pix2InputRef} type="file" accept="image/*" className="hidden" onChange={e => handlePixUpload(e, 2)} />

            {/* BLOCO 62: chave do RECEBIMENTO — o QR do Pix a vista cobrado na entrega usa essa chave */}
            <div className="border-t border-gray-100 pt-4 space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <label className="text-[9px] font-black text-gray-400 uppercase">Chave do recebimento (QR do Pix — PDV e entrega)</label>
                {(() => {
                  const v = (props.pixChave || '').trim();
                  if (!v) return <span className="text-[8px] font-black uppercase px-2 py-0.5 rounded-md bg-gray-100 text-gray-500">Padrão: CPF {formatPixKey('01735712043')}</span>;
                  const n = normalizarChavePix(v);
                  return n.valida
                    ? <span className="text-[8px] font-black uppercase px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-600"><i className="fa-solid fa-check mr-1"></i>{n.tipo} válida</span>
                    : <span className="text-[8px] font-black uppercase px-2 py-0.5 rounded-md bg-rose-50 text-rose-600"><i className="fa-solid fa-triangle-exclamation mr-1"></i>{n.erro || 'Chave inválida'}</span>;
                })()}
              </div>
              <input
                value={props.pixChave || ''}
                onChange={e => props.setPixChave(e.target.value)}
                placeholder="CPF, CNPJ, telefone, e-mail ou chave aleatória"
                className="w-full p-3 bg-gray-50 border border-gray-100 rounded-xl text-sm font-bold outline-none focus:ring-2 focus:ring-teal-100"
              />
              <p className="text-[8px] text-gray-400 font-semibold leading-snug">Chave que RECEBE nas duas telas: no PDV da pronta entrega (QR gerado com o valor da venda, ao escolher Pix) e na entrega da pré-venda. Aceita CPF, CNPJ, telefone (com DDD), e-mail ou chave aleatória. Vazio = usa o padrão (CPF 017.357.120-43).</p>
            </div>
          </div>
            </>
          )}

          {/* ===== SUB-ABA SISTEMA — margens de preço + melhorias liga/desliga ===== */}
          {settingsTab === 'SISTEMA' && (
            <>
          <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-sm mx-2 space-y-4">
            <h3 className="font-black text-gray-800 uppercase text-xs tracking-wider"><i className="fa-solid fa-percent text-amber-600 mr-2"></i>Margem de Lucro Global</h3>
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold text-gray-600 uppercase">Ativar margem automatica</span>
              <button onClick={() => props.setMargemGlobalAtiva(!props.margemGlobalAtiva)} className={`w-12 h-7 rounded-full relative transition-colors ${props.margemGlobalAtiva ? 'bg-blue-600' : 'bg-gray-300'}`}><div className={`absolute top-0.5 w-6 h-6 bg-white rounded-full transition-all shadow-sm ${props.margemGlobalAtiva ? 'left-5.5' : 'left-0.5'}`}></div></button>
            </div>
            {props.margemGlobalAtiva && (
              <div><label className="text-[9px] font-black text-gray-400 uppercase block mb-1">Margem Padrao (%)</label><input type="number" value={props.margemGlobalValor} onChange={e => props.setMargemGlobalValor(parseFloat(e.target.value) || 0)} className="w-full p-3 bg-gray-50 border border-gray-100 rounded-xl text-sm font-bold outline-none focus:ring-2 focus:ring-amber-100" /></div>
            )}
            <div className="border-t border-gray-100 pt-3">
              <div className="flex items-center justify-between mb-3"><span className="text-[11px] font-bold text-gray-600 uppercase">Preco minimo obrigatorio</span><button onClick={() => props.setMargemMinimaAtiva(!props.margemMinimaAtiva)} className={`w-12 h-7 rounded-full relative transition-colors ${props.margemMinimaAtiva ? 'bg-amber-600' : 'bg-gray-300'}`}><div className={`absolute top-0.5 w-6 h-6 bg-white rounded-full transition-all shadow-sm ${props.margemMinimaAtiva ? 'left-5.5' : 'left-0.5'}`}></div></button></div>
              {props.margemMinimaAtiva && (<div><label className="text-[9px] font-black text-gray-400 uppercase block mb-1">Margem Minima (%)</label><input type="number" value={props.margemMinima} onChange={e => props.setMargemMinima(parseFloat(e.target.value) || 0)} className="w-full p-3 bg-gray-50 border border-gray-100 rounded-xl text-sm font-bold outline-none focus:ring-2 focus:ring-amber-100" /></div>)}
            </div>
          </div>

          <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-sm mx-2 space-y-4">
            <h3 className="font-black text-gray-800 uppercase text-xs tracking-wider"><i className="fa-solid fa-wand-magic-sparkles text-violet-600 mr-2"></i>Melhorias do sistema (liga / desliga)</h3>
            {(() => {
              const m = props.melhorias || { trocaSeparacao: true, pushEntrega: true, whatsapp: true, bairroCard: true, fotoEntrega: true, pushFalha: true };
              const setM = (k: keyof MelhoriasFlags, val: boolean) => { if (props.setMelhorias) props.setMelhorias({ ...m, [k]: val }); };
              const itens: { k: keyof MelhoriasFlags; icon: string; cor: string; titulo: string; desc: string }[] = [
                { k: 'trocaSeparacao', icon: 'fa-solid fa-right-left', cor: 'text-orange-500', titulo: 'Trocas na separação', desc: 'Secretário ajusta as trocas no card e sai no cupom' },
                { k: 'pushEntrega', icon: 'fa-solid fa-bell', cor: 'text-emerald-500', titulo: 'Avisar vendedor na entrega', desc: 'Push quando a venda dele é entregue e a comissão entra' },
                { k: 'pushFalha', icon: 'fa-solid fa-triangle-exclamation', cor: 'text-rose-500', titulo: 'Avisar vendedor na falha', desc: 'Push quando a entrega do cliente dele não rolar' },
                { k: 'whatsapp', icon: 'fa-brands fa-whatsapp', cor: 'text-green-600', titulo: 'Zap para o cliente', desc: 'Botão na fila avisando que o pedido está a caminho' },
                { k: 'bairroCard', icon: 'fa-solid fa-city', cor: 'text-violet-500', titulo: 'Bairro em destaque', desc: 'Bairro visível no card para juntar entregas vizinhas' },
                { k: 'fotoEntrega', icon: 'fa-solid fa-camera', cor: 'text-blue-500', titulo: 'Foto da entrega', desc: 'Foto opcional da entrega concluída (prova)' },
              ];
              return (
                <div className="space-y-3">
                  {itens.map(it => (
                    <div key={it.k} className="flex items-center justify-between border-t border-gray-50 pt-3 first:border-0 first:pt-0">
                      <div className="flex items-center gap-3 pr-2">
                        <i className={`${it.icon} ${it.cor} text-base w-5 text-center`}></i>
                        <div><p className="text-[11px] font-black text-gray-700 uppercase">{it.titulo}</p><p className="text-[8px] font-bold text-gray-400 uppercase">{it.desc}</p></div>
                      </div>
                      <button onClick={() => setM(it.k, !m[it.k])} className={`w-12 h-7 rounded-full relative transition-colors flex-shrink-0 ${m[it.k] ? 'bg-emerald-500' : 'bg-gray-300'}`}><div className={`absolute top-0.5 w-6 h-6 bg-white rounded-full transition-all shadow-sm ${m[it.k] ? 'left-5.5' : 'left-0.5'}`}></div></button>
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>
            </>
          )}

          {/* ===== SUB-ABA INTEGRAÇÕES — catálogo do portal, ERP fiscal, estoque ===== */}
          {settingsTab === 'INTEGRACOES' && (
            <>
          <div className="bg-white rounded-3xl p-6 border border-emerald-100 shadow-sm mx-2 space-y-3">
            <h3 className="font-black text-gray-800 uppercase text-xs tracking-wider"><i className="fa-solid fa-store text-emerald-600 mr-2"></i>Catalogo do Portal do Cliente</h3>
            <p className="text-[10px] text-gray-400 font-semibold leading-snug">Ordem, nomes, fotos e caixas do catalogo que o cliente ve no portal — tudo linkado ao estoque central.</p>
            <button onClick={() => setActiveTab('CATALOGO_PORTAL')} className="w-full py-3 rounded-xl text-[10px] font-black uppercase bg-emerald-600 text-white active:scale-95 shadow-sm flex items-center justify-center gap-2"><i className="fa-solid fa-sliders"></i>Abrir Gestao de Catalogo</button>
          </div>

          {/* BLOCO 108: ERP organizado — cada config em seu card, nada numa tela só */}
          <div className="bg-white rounded-3xl p-6 border border-violet-100 shadow-sm mx-2 space-y-3">
            <h3 className="font-black text-gray-800 uppercase text-xs tracking-wider"><i className="fa-solid fa-file-invoice text-violet-600 mr-2"></i>ERP Fiscal & Automacões</h3>
            <p className="text-[10px] text-gray-400 font-semibold leading-snug">Dados do emitente (CNPJ), NFC-e automática, modo cupom, webhook do Inter (baixa automática do boleto pago + log de eventos) — tudo liga/desliga em um lugar.</p>
            <button onClick={() => setActiveTab('CONFIG_ERP')} className="w-full py-3 rounded-xl text-[10px] font-black uppercase bg-violet-600 text-white active:scale-95 shadow-sm flex items-center justify-center gap-2"><i className="fa-solid fa-gears"></i>Abrir Configuracoes ERP</button>
          </div>
          <div className="bg-white rounded-3xl p-6 border border-blue-100 shadow-sm mx-2 space-y-3">
            <h3 className="font-black text-gray-800 uppercase text-xs tracking-wider"><i className="fa-solid fa-boxes-stacked text-blue-600 mr-2"></i>Movimentações de Estoque</h3>
            <p className="text-[10px] text-gray-400 font-semibold leading-snug">Kardex completo: TODAS as entradas (XML/manual) e saídas (venda) com custo, saldo e quem fez.</p>
            <button onClick={() => setActiveTab('ESTOQUE_MOV')} className="w-full py-3 rounded-xl text-[10px] font-black uppercase bg-blue-600 text-white active:scale-95 shadow-sm flex items-center justify-center gap-2"><i className="fa-solid fa-arrow-right-arrow-left"></i>Abrir Kardex de Estoque</button>
          </div>
            </>
          )}

        </div>
      )}

            {confirmAction && (
        <ConfirmModal title={confirmAction.title} message={confirmAction.message} icon={confirmAction.icon} iconColor={confirmAction.iconColor} type={(confirmAction.type as any) || 'confirm'} onConfirm={confirmAction.onConfirm} onCancel={() => setConfirmAction(null)} />
      )}
      {confirmDelete && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-[200] flex items-center justify-center p-6"><div className="bg-white w-full max-w-xs rounded-3xl p-8 text-center shadow-2xl"><h3 className="font-black text-gray-800 text-lg mb-4">Excluir Item?</h3><p className="text-sm text-gray-500 mb-6 font-medium uppercase">Deseja realmente excluir "{confirmDelete.name}"?</p><div className="flex flex-col gap-2"><button onClick={handleConfirmDelete} className="w-full bg-rose-600 text-white font-black py-4 rounded-2xl shadow-lg active:scale-95 uppercase text-xs tracking-widest">Sim, Excluir</button><button onClick={() => setConfirmDelete(null)} className="w-full py-3 text-gray-400 font-bold uppercase text-[10px] tracking-widest">Cancelar</button></div></div></div>
      )}

      {selectedSale && (
        /* BLOCO 78: cupom DIRETO (mesmo padrao do Vendedor/Historico) — o modal
           antigo embrulhava o Cupom numa caixa max-h-[90vh] + overflow-hidden +
           animacao com transform, que prendia o Cupom (fixed) dentro da caixa:
           IMPRIMIR/COPIAR/FECHAR ficavam fora da vista ("botoes nao aparecem").
           O Cupom ja e tela cheia com rolagem propria e botao FECHAR. */
        <Cupom sale={selectedSale} client={props.clients.find(c => c.id === selectedSale.clientId) || {} as Client} products={props.products} onClose={() => setSelectedSale(null)} onDeleteSale={props.deleteSale} allowDelete={true} allowNota podeCancelarNota onNotaCancelada={() => { void props.reloadSales?.(); }} />
      )}

      {viewingClientHistory && <ClientHistory client={viewingClientHistory} sales={props.sales} products={props.products} onClose={() => setViewingClientHistory(null)} />}

      {/* ============================================================ */}
      {/* PAINEL DE NOTIFICAÇÕES (WhatsApp-style) */}
      {/* ============================================================ */}
      {showNotifPanel && (
        <div className="fixed inset-0 z-[500]" onClick={() => { setShowNotifPanel(false); markAllRead(); }}>
          <div className="absolute top-2 right-2 left-2 sm:left-auto w-auto sm:w-80 max-h-[80vh] bg-white rounded-3xl shadow-2xl border border-gray-100 overflow-hidden animate-in slide-in-from-top-right duration-300" onClick={e => e.stopPropagation()}>
            <div className="bg-gradient-to-br from-blue-600 to-indigo-700 p-4 flex items-center justify-between">
              <h3 className="font-black text-white text-sm uppercase">Notificacoes</h3>
              <div className="flex gap-2">
                {/* BLOCO 221: "Marcar lidas" zera o badge UNIFICADO e grava no banco */}
                {badgeAvisos > 0 && <button onClick={markAllRead} className="text-white/70 text-[9px] font-bold uppercase active:scale-95">Marcar lidas</button>}
                <button onClick={() => setShowNotifPanel(false)} className="text-white/70 active:scale-95"><i className="fa-solid fa-xmark"></i></button>
              </div>
            </div>
            {/* BLOCO 221: baixas automáticas ganham atalho direto para o Log */}
            {badgeAvisos > 0 && (
              <button onClick={() => { setShowNotifPanel(false); setActiveTab('LOG_BAIXAS'); }} className="w-full bg-teal-50 border-b border-teal-100 px-4 py-2.5 text-[9px] font-black uppercase text-teal-700 flex items-center justify-center gap-2 active:scale-[0.98]">
                <i className="fa-solid fa-clipboard-list"></i>Abrir Log de Baixas
              </button>
            )}
            <div className="overflow-y-auto max-h-[60vh]">
              {/* BLOCO 221: lista UNIFICADA — avisos persistidos (servidor) + efêmeros do realtime */}
              {notifMerged.length === 0 && (
                <div className="p-8 text-center"><i className="fa-solid fa-bell-slash text-3xl text-gray-200 mb-3"></i><p className="text-[10px] text-gray-400 font-bold uppercase">Nenhuma notificacao</p></div>
              )}
              {notifMerged.map((n, i) => {
                const typeInfo = NOTIFICATION_TYPES.find(t => t.type === n.type);
                return (
                  <div key={n.id + i} className={`px-4 py-3 flex items-start gap-3 border-b border-gray-50 transition-all ${!n.read ? (n.type === 'BAIXA_BOLETO' ? 'bg-teal-50/50' : 'bg-blue-50/50') : ''}`}>
                    <div className={`w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 ${n.type === 'NOVA_VENDA' ? 'bg-emerald-100' : n.type === 'RECEBIMENTO' ? 'bg-blue-100' : n.type === 'BAIXA_BOLETO' ? 'bg-teal-100' : 'bg-gray-100'}`}>
                      <i className={`${typeInfo?.icon || 'fa-solid fa-bell'} ${typeInfo?.color || 'text-gray-400'} text-sm`}></i>
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-[10px] font-black text-gray-800 uppercase leading-tight">{n.title}</p>
                      <p className="text-[9px] text-gray-500 font-semibold mt-0.5">{n.body}</p>
                      <p className="text-[8px] text-gray-300 mt-1">{new Date(n.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</p>
                    </div>
                    {!n.read && <div className={`w-2 h-2 rounded-full flex-shrink-0 mt-1.5 ${n.type === 'BAIXA_BOLETO' ? 'bg-teal-500' : 'bg-blue-500'}`}></div>}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* ============================================================ */}
      {/* MODAL DE LOCALIZAÇÃO DO VENDEDOR */}
      {/* ============================================================ */}
      {showLocationModal && (() => {
        const loc = locationMap[showLocationModal.userId];
        // loc pode ser null - tratado no JSX abaixo
        const timeAgo = loc ? Math.floor((Date.now() - new Date(loc.updated_at).getTime()) / 60000) : null;
        const timeStr = timeAgo === null ? 'N/A' : timeAgo < 1 ? 'Agora mesmo' : timeAgo < 60 ? `${timeAgo} min atrás` : `${Math.floor(timeAgo / 60)}h ${timeAgo % 60}min atrás`;
        const isStale = timeAgo !== null && timeAgo > 10;
        return (
          <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[500] flex items-end sm:items-center justify-center" onClick={() => setShowLocationModal(null)}>
            <div className="bg-white w-full sm:max-w-sm rounded-t-[2rem] sm:rounded-[2rem] max-h-[90dvh] overflow-y-auto pb-[env(safe-area-inset-bottom)] shadow-2xl animate-in slide-in-from-bottom duration-300" onClick={e => e.stopPropagation()}>
              <div className="bg-gradient-to-br from-emerald-600 to-teal-700 p-5 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 bg-white/20 rounded-xl flex items-center justify-center"><i className="fa-solid fa-location-dot text-white text-lg"></i></div>
                  <div><h3 className="font-black text-white text-sm uppercase">Localizacao</h3><p className="text-white/70 text-[9px] font-bold uppercase">{showLocationModal.userName}</p></div>
                </div>
                <button onClick={() => setShowLocationModal(null)} className="text-white/70 active:scale-90"><i className="fa-solid fa-xmark text-lg"></i></button>
              </div>
              {loc ? (<>
              <div className="relative">
                <iframe width="100%" height="220" style={{ border: 0 }} loading="lazy" src={`https://www.google.com/maps/embed/v1/place?key=AIzaSyBFw0Qbyq9zTFTd-tUY6dZWTgaQzuU17R8&q=${loc.lat},${loc.lng}&zoom=16`} className="w-full" />
                {isStale && <div className="absolute top-2 right-2 bg-orange-500 text-white text-[8px] font-black px-2 py-1 rounded-lg uppercase shadow">Desatualizada</div>}
              </div>
              <div className="p-5 space-y-3">
                <div className="flex items-center gap-3 bg-gray-50 p-3 rounded-2xl">
                  <div className="w-8 h-8 bg-blue-100 rounded-xl flex items-center justify-center"><i className="fa-solid fa-crosshairs text-blue-600 text-xs"></i></div>
                  <div><p className="text-[9px] font-black text-gray-400 uppercase">Coordenadas</p><p className="text-[11px] font-bold text-gray-700">{loc.lat.toFixed(6)}, {loc.lng.toFixed(6)}</p></div>
                </div>
                <div className="flex items-center gap-3 bg-gray-50 p-3 rounded-2xl">
                  <div className={`w-8 h-8 ${isStale ? 'bg-orange-100' : 'bg-emerald-100'} rounded-xl flex items-center justify-center`}><i className={`fa-solid fa-clock ${isStale ? 'text-orange-600' : 'text-emerald-600'} text-xs`}></i></div>
                  <div><p className="text-[9px] font-black text-gray-400 uppercase">Ultima atualizacao</p><p className={`text-[11px] font-bold ${isStale ? 'text-orange-600' : 'text-emerald-600'}`}>{timeStr}</p></div>
                </div>
                <a href={`https://www.google.com/maps/dir/?api=1&destination=${loc.lat},${loc.lng}`} target="_blank" rel="noopener noreferrer" className="w-full bg-emerald-600 text-white font-black py-4 rounded-2xl shadow-lg active:scale-95 uppercase text-xs tracking-widest flex items-center justify-center gap-2">
                  <i className="fa-solid fa-diamond-turn-right"></i> Abrir no Google Maps
                </a>
              </div>
              </>) : (
                <div className="p-8 text-center space-y-4">
                  <div className="w-16 h-16 bg-gray-100 rounded-full flex items-center justify-center mx-auto">
                    <i className="fa-solid fa-location-crosshairs text-gray-300 text-2xl"></i>
                  </div>
                  <div>
                    <p className="font-black text-gray-800 text-sm uppercase">Sem Localizacao</p>
                    <p className="text-[10px] text-gray-400 font-semibold mt-2">Este vendedor ainda nao enviou nenhuma posicao. No aparelho dele:<br />1. Atualize o app (recarregue a pagina)<br />2. Aceite a permissao de localizacao<br />3. Veja se aparece o chip <b>GPS ok</b> na tela</p>
                  </div>
                  <button onClick={() => handleViewLocation(showLocationModal.userId, showLocationModal.userName)} disabled={locationLoading === showLocationModal.userId} className="bg-blue-50 text-blue-600 font-black py-3 px-6 rounded-2xl uppercase text-[10px] tracking-widest inline-flex items-center gap-2 active:scale-95">
                    <i className={`fa-solid ${locationLoading === showLocationModal.userId ? "fa-spinner fa-spin" : "fa-rotate"}`}></i>
                    {locationLoading === showLocationModal.userId ? "Buscando..." : "Tentar Novamente"}
                  </button>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* ============================================================ */}
      {/* MODAL DE PREFERÊNCIAS DE NOTIFICAÇÃO */}
      {/* ============================================================ */}
      {showNotifPrefs && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[500] flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-sm rounded-3xl shadow-2xl animate-in zoom-in-95 duration-200 max-h-[88dvh] overflow-y-auto">
            <div className="bg-gradient-to-br from-blue-600 to-indigo-700 p-6 text-center">
              <div className="w-14 h-14 bg-white/20 rounded-full flex items-center justify-center mx-auto mb-3"><i className="fa-solid fa-sliders text-white text-2xl"></i></div>
              <h3 className="font-black text-white text-sm uppercase tracking-tight">Preferencias de Notificacao</h3>
              <p className="text-white/70 text-[9px] font-bold mt-1">Selecione quais notificacoes deseja receber</p>
            </div>
            <div className="p-6 space-y-3">
              {NOTIFICATION_TYPES.map(nt => (
                <div key={nt.type} className="flex items-center justify-between p-3 bg-gray-50 rounded-2xl">
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-xl bg-white flex items-center justify-center shadow-sm"><i className={`${nt.icon} ${nt.color} text-sm`}></i></div>
                    <span className="text-[11px] font-black text-gray-700 uppercase">{nt.label}</span>
                  </div>
                  <button onClick={() => toggleNotifPref(nt.type)} className={`w-12 h-9 rounded-full relative transition-colors ${notifPrefs.includes(nt.type) ? 'bg-blue-600' : 'bg-gray-300'}`}><div className={`absolute top-1.5 w-6 h-6 bg-white rounded-full transition-all shadow-sm ${notifPrefs.includes(nt.type) ? 'left-5' : 'left-1'}`}></div></button>
                </div>
              ))}
            </div>
            <div className="p-5 pt-0"><button onClick={() => setShowNotifPrefs(false)} className="w-full bg-gray-100 text-gray-600 font-black py-4 rounded-2xl active:scale-95 uppercase text-xs tracking-widest">Fechar</button></div>
          </div>
        </div>
      )}

      {/* ============================================================ */}
      {/* MODAL DE FOTO DO COMPROVANTE (PORTAL DO CLIENTE)            */}
      {/* ============================================================ */}
      {fotoComprovanteModal && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[260] flex items-end sm:items-center justify-center p-4" onClick={() => setFotoComprovanteModal(null)}>
          <div className="bg-white w-full max-w-md rounded-t-[2rem] sm:rounded-[2rem] max-h-[90dvh] overflow-y-auto pb-[env(safe-area-inset-bottom)] shadow-2xl animate-in slide-in-from-bottom duration-300" onClick={e => e.stopPropagation()}>
            <div className="bg-gradient-to-br from-teal-500 to-emerald-600 p-5 flex items-center justify-between">
              <div>
                <h3 className="font-black text-white text-sm uppercase">Comprovante do Cliente</h3>
                <p className="text-white/70 text-[9px] font-bold mt-1">{fotoComprovanteModal.titulo}</p>
              </div>
              <button onClick={() => setFotoComprovanteModal(null)} className="text-white/70 active:scale-90"><i className="fa-solid fa-xmark text-lg"></i></button>
            </div>
            <div className="p-5">
              {fotoComprovanteUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={fotoComprovanteUrl} className="w-full max-h-[55dvh] object-contain rounded-2xl border border-gray-100" alt="Comprovante do cliente" />
              ) : (
                <div className="py-14 flex flex-col items-center gap-3">
                  <div className="w-8 h-8 border-4 border-teal-100 border-t-teal-500 rounded-full animate-spin"></div>
                  <p className="text-[10px] font-black text-gray-400 uppercase">Carregando foto...</p>
                </div>
              )}
            </div>
            <div className="p-5 pt-0">
              <button onClick={() => setFotoComprovanteModal(null)} className="w-full bg-gray-100 text-gray-500 font-black py-3 rounded-2xl active:scale-95 uppercase text-[10px]">Fechar</button>
            </div>
          </div>
        </div>
      )}

      {/* ============================================================
          BLOCO 142 — MODAL CANCELAR NOTA (Vendas Realizadas): justificativa
          obrigatória (regra SEFAZ, min. 15) + contagem do prazo AO VIVO;
          venceu durante a digitação = botão fica INATIVO na hora.
          ============================================================ */}
      {cancelNotaModal && (() => {
        const pzAgora = prazoCancelamentoNota({ tipo: cancelNotaModal.sale.notaTipo, status: cancelNotaModal.sale.notaStatus, emitidaEm: cancelNotaModal.sale.notaEmitidaEm, fallbackData: cancelNotaModal.sale.data, agora: agoraFiscal });
        return (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[260] flex items-end sm:items-center justify-center p-4" onClick={() => !cancelNotaBusy && setCancelNotaModal(null)}>
          <div className="bg-white w-full max-w-md rounded-t-[2rem] sm:rounded-[2rem] max-h-[90dvh] overflow-y-auto pb-[env(safe-area-inset-bottom)] shadow-2xl animate-in slide-in-from-bottom duration-300" onClick={e => e.stopPropagation()}>
            <div className="bg-gradient-to-br from-rose-500 to-red-600 p-5 flex items-center justify-between">
              <div>
                <h3 className="font-black text-white text-sm uppercase">Cancelar nota na SEFAZ</h3>
                <p className="text-white/70 text-[9px] font-bold mt-1">{rotuloDocumentoNota(cancelNotaModal.sale.notaTipo, 'NF')} {cancelNotaModal.sale.notaNumero || ''} · {nomeClienteDe(cancelNotaModal.sale.clientId)}</p>
              </div>
              <button onClick={() => !cancelNotaBusy && setCancelNotaModal(null)} className="text-white/70 active:scale-90" aria-label="Fechar"><i className="fa-solid fa-xmark text-lg"></i></button>
            </div>
            <div className="p-5 space-y-4">
              {/* Contagem AO VIVO do prazo (tick 15s) */}
              <div className={`rounded-2xl border px-3 py-2.5 ${pzAgora.expirado ? 'bg-gray-50 border-gray-200' : 'bg-amber-50 border-amber-200'}`}>
                {pzAgora.expirado ? (
                  <p className="text-[9px] font-bold text-gray-500 leading-snug"><i className="fa-solid fa-clock mr-1"></i>Prazo SEFAZ VENCIDO — a janela de {pzAgora.prazoLabel} após a autorização acabou e o evento seria recusado.</p>
                ) : (
                  <p className="text-[9px] font-black text-amber-700 uppercase tracking-wide"><i className="fa-solid fa-stopwatch mr-1"></i>Restam {pzAgora.textoRestante} para cancelar (regra SEFAZ: {pzAgora.prazoLabel})</p>
                )}
              </div>
              <div className="bg-rose-50 border border-rose-100 rounded-2xl p-3">
                <p className="text-[9px] font-bold text-rose-600 leading-snug"><i className="fa-solid fa-triangle-exclamation mr-1"></i>O cancelamento é IRREVERSÍVEL e enviado à SEFAZ com justificativa. O XML original continua existindo (evento de cancelamento). NFC-e: até 30 min · NF-e: até 24h.</p>
              </div>
              <div>
                <label className="block text-[9px] font-black text-gray-400 uppercase ml-1 mb-1">Justificativa (mínimo 15 caracteres)</label>
                <textarea value={cancelNotaJust} onChange={e => setCancelNotaJust(e.target.value)} rows={3} maxLength={255} placeholder="Ex.: Erro na emissão — valores divergentes." className="w-full p-4 bg-gray-50 rounded-2xl font-semibold text-sm outline-none focus:ring-2 focus:ring-rose-100 resize-none" />
              </div>
              <div className="flex gap-2">
                <button onClick={() => setCancelNotaModal(null)} disabled={cancelNotaBusy} className="flex-1 bg-gray-100 text-gray-500 rounded-2xl py-3.5 text-[11px] font-black uppercase active:scale-95 disabled:opacity-60">Voltar</button>
                <button onClick={() => void confirmarCancelNota()} disabled={cancelNotaBusy || cancelNotaJust.trim().length < 15 || pzAgora.expirado} className="flex-1 bg-rose-600 text-white rounded-2xl py-3.5 text-[11px] font-black uppercase active:scale-95 disabled:opacity-60">
                  {cancelNotaBusy ? <i className="fa-solid fa-spinner fa-spin"></i> : pzAgora.expirado ? 'Fora do prazo' : 'Cancelar nota'}
                </button>
              </div>
            </div>
          </div>
        </div>
        );
      })()}

      {/* BLOCO 136: o SHEET antigo de notas pendentes foi substituído pela
          ABA NOTAS_PENDENTES (renderizada no fluxo de abas, acima). */}
    </div>
  );
};
export default AdminDashboard;