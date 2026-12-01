/**
 * BLOCO 215 — CARGA FISCAL: REMESSA PARA VENDA AMBULANTE (CFOP 5949) +
 * DEVOLUÇÃO AUTOMÁTICA DA CARGA (CFOP 1949 — entrada própria).
 *
 * Pergunta do dono: "meu vendedor sai com 50 caixas de Doritos 75g, fica 1
 * semana fora vendendo a pronta entrega (emite DANFE mini NF-e na hora),
 * quero que a CARGA dele gere um documento e que o DEVOLVER faça a devolução
 * automaticamente, tudo atrelado à carga carregada".
 *
 * RESPOSTA FISCAL (os nomes com 100% de certeza):
 *  - O documento da CARGA NÃO é "documento de transporte" (isso é CT-e, só
 *    para frete de terceiros — a van da própria empresa não precisa).
 *  - É a NF-e modelo 55 de REMESSA: natureza "REMESSA PARA VENDA AMBULANTE",
 *    CFOP 5949 "Outra saída não especificada" (mesma UF; 6949 fora),
 *    SEM PAGAMENTO (tPag 90), indPres 9, CSOSN 900 (Simples — igual ao que o
 *    contador orientou nas notas especiais; 400/500 ficam à mão para o
 *    contador trocar no LIVRE).
 *  - Cada VENDA da jornada continua sendo NF-e 55 CFOP 5102 (DANFE mini na
 *    hora — já existe no app).
 *  - No RETORNO, o que não vendeu volta com NF-e de ENTRADA própria
 *    (BLOCO 257: tpNF 0 — tipo_documento 0 no payload da Focus):
 *    natureza "DEVOLUÇÃO DE REMESSA PARA VENDA AMBULANTE", CFOP 1949
 *    (2949 fora do estado), finalidade 4 (devolução/retorno), SEM PAGAMENTO,
 *    REFERENCIANDO a chave da NF-e de remessa (notas_referenciadas —
 *    BLOCO 256: lista de OBJETOS { chave_nfe }, nunca string crua).
 *  - Fechamento fiscal da jornada: remessa (50 cx) − vendas (NF-e 5102) =
 *    devolução (49 cx). O estoque do app fecha pela mecânica própria (a venda
 *    baixa o estoque_principal no ato e a devolução mecânica devolve a carga).
 *
 * Este módulo é PURA (sem env, sem rede) e monta NotaEspecialInput — o motor
 * do Bloco 182 (notaEspecial.ts) que já sabe CFOP/CSOSN/UF/pagamento/ref —
 * e o /api/cargas-fiscal emite pela Focus igual às notas especiais.
 */

import {
  DestinatarioNotaEspecial,
  ItemNotaEspecial,
  NotaEspecialInput,
} from '@/lib/notaEspecial';

const soDig = (v?: string | null): string => (v || '').replace(/\D/g, '');
const round2Safe = (v: number): number => Math.round(v * 100) / 100;

export const NATUREZA_REMESSA = 'REMESSA PARA VENDA AMBULANTE';
export const NATUREZA_DEVOLUCAO_REMESSA = 'DEVOLUÇÃO DE REMESSA PARA VENDA AMBULANTE';
export const CFOP_REMESSA = '5949';
export const CFOP_DEVOLUCAO_REMESSA = '1949';

/**
 * BLOCO 245 — PRAZO DE DEVOLUÇÃO DA REMESSA (regra do dono):
 * "quando eu devolver tem que ser até 14 dias né, me de o aviso que eu
 * preciso devolver e gerar uma nova nf então".
 * O remanescente da remessa 5949 tem até 14 DIAS da emissão da NF-e mais
 * antiga da jornada para voltar pela devolução 1949; passou o prazo, a
 * carga tem que ser DEVOLVIDA e a carga nova ganha NOVA remessa.
 */
export const PRAZO_DEVOLUCAO_DIAS = 14;

export interface PrazoDevolucao {
  diasLimite: number;
  /** criado_em da remessa mais antiga ativa (referência da contagem). */
  referencia: string;
  /** data limite = emissão + 14 dias (ISO). */
  dataLimite: string;
  /** dias que ainda faltam (0 no dia do limite; negativo quando vencida). */
  diasRestantes: number;
  vencida: boolean;
  /** quantos dias já passaram do limite (0 se não vencida). */
  diasVencida: number;
}

/**
 * BLOCO 245 — prazo de devolução da JORNADA: conta sempre da remessa ATIVA
 * mais antiga (é a que vence primeiro). Sem remessa ativa = null.
 */
export function prazoDevolucaoDaJornada(
  remessas: { criado_em: string }[],
  agoraTs: number = Date.now(),
): PrazoDevolucao | null {
  const datas = remessas
    .map(r => new Date(r.criado_em).getTime())
    .filter(t => Number.isFinite(t) && t > 0)
    .sort((a, b) => a - b);
  if (datas.length === 0) return null;
  const inicio = datas[0];
  const limiteTs = inicio + PRAZO_DEVOLUCAO_DIAS * 86_400_000;
  const diffMs = limiteTs - agoraTs;
  const diasRestantes = Math.floor(diffMs / 86_400_000);
  const vencida = diffMs < 0;
  return {
    diasLimite: PRAZO_DEVOLUCAO_DIAS,
    referencia: new Date(inicio).toISOString(),
    dataLimite: new Date(limiteTs).toISOString(),
    diasRestantes,
    vencida,
    // BLOCO 245: mesma base do badge por remessa (floor) — nunca 0 quando
    // vencida, senão o banner diria "vencido há 0 dias".
    diasVencida: vencida ? Math.max(1, -diasRestantes) : 0,
  };
}

export interface ItemCargaFiscal {
  produtoId: string;
  nome: string;
  codigo?: string;
  ncm?: string;
  ean?: string;
  unidade?: string;
  origem?: string;
  quantidade: number;
  valorUnitario: number;
}

export interface EmitenteCargaFiscal {
  nome: string;
  cnpj: string;
  ie?: string;
  logradouro?: string;
  numero?: string;
  bairro?: string;
  municipio?: string;
  uf?: string;
  cep?: string;
}

/** Texto que sobe na NF-e de remessa (informações complementares).
 *  BLOCO 259 — texto CURTO novamente: a versão longa do 258 inflava a seção
 *  de dados adicionais da DANFE e desmontava o layout da nota da carga.
 *  Mantém a caracterização essencial (mercadoria EM TRÂNSITO com INTENÇÃO DE
 *  VENDA — não é venda neste ato) em 1 frase compacta. */
export function informacoesRemessaCarga(opts: {
  vendedor: string;
  dias: number;
  placa?: string;
  pesoKg?: number;
  uf?: string;
}): string {
  const veiculo = opts.placa
    ? ` Veículo: placa ${opts.placa}${opts.pesoKg && opts.pesoKg > 0 ? `, peso bruto ${opts.pesoKg.toFixed(2)} kg` : ''}.`
    : '';
  return (
    `Mercadoria EM TRÂNSITO para venda ambulante, na posse do vendedor ${opts.vendedor || '(vendedor)'}, COM INTENÇÃO DE VENDA ` +
    `(${opts.dias} dia(s)) — não é venda neste ato (sem pagamento); cada venda sai por NF-e 5102 na hora. ` +
    `Remanescente retorna por NF-e de entrada 1949 em até ${PRAZO_DEVOLUCAO_DIAS} dias, ref. esta nota, conforme legislação vigente.` +
    veiculo
  );
}

/** Texto da devolução (referencia a remessa por número/chave).
 *  BLOCO 259 — CURTO de novo (a versão longa do 258 desmontava a DANFE).
 *  Mantém a caracterização: mercadoria EM TRÂNSITO COM INTENÇÃO DE VENDA que
 *  não foi vendida; retorna SEM compra/venda neste ato. */
export function informacoesDevolucaoCarga(vendedor: string, remessaNumero: string, uf?: string): string {
  return (
    `Devolução do remanescente NÃO VENDIDO da remessa nº ${remessaNumero || '—'} — mercadoria EM TRÂNSITO COM INTENÇÃO DE VENDA ` +
    `que não foi vendida; retorna SEM compra/venda neste ato (sem pagamento), conforme legislação vigente.`
  );
}

/** Destinatário da remessa/devolução: a PRÓPRIA empresa (entrada/saída própria). */
export function destinatarioDaEmpresa(e: EmitenteCargaFiscal): DestinatarioNotaEspecial {
  return {
    nome: e.nome || 'PROPRIA EMPRESA',
    cpfCnpj: soDig(e.cnpj),
    ie: e.ie || '',
    logradouro: e.logradouro || 'SEDE',
    numero: e.numero || 'S/N',
    bairro: e.bairro || 'CENTRO',
    municipio: e.municipio || 'CIDADE',
    uf: (e.uf || 'RS').toUpperCase().slice(0, 2),
    cep: e.cep || '',
  };
}

function itensParaNota(itens: ItemCargaFiscal[], cfop: string, tributacao: string): ItemNotaEspecial[] {
  return itens.map(it => ({
    codigo: it.codigo || it.produtoId.slice(0, 8).toUpperCase(),
    descricao: it.nome,
    ncm: it.ncm,
    ean: it.ean,
    unidade: it.unidade || 'UN',
    origem: it.origem,
    cfop,
    tributacao,
    quantidade: Math.max(0, it.quantidade),
    valorUnitario: Math.max(0, it.valorUnitario),
  }));
}

/** REMESSA: carga da van -> NF-e 55 CFOP 5949 SEM PAGAMENTO (indPres 9). */
export function montarInputRemessaCarga(opts: {
  itens: ItemCargaFiscal[];
  emitente: EmitenteCargaFiscal;
  vendedor: string;
  dias: number;
  placa?: string;
  pesoKg?: number;
}): NotaEspecialInput {
  return {
    tipo: 'LIVRE',
    natureza: NATUREZA_REMESSA,
    finalidade: 1,
    cfopAutoUf: true,
    presenca: 9,
    destinatario: destinatarioDaEmpresa(opts.emitente),
    itens: itensParaNota(opts.itens, CFOP_REMESSA, '900'),
    pagamentoForma: '90', // SEM PAGAMENTO (tPag 90) — remessa não é venda
    informacoes: informacoesRemessaCarga({ vendedor: opts.vendedor, dias: opts.dias, placa: opts.placa, pesoKg: opts.pesoKg, uf: opts.emitente?.uf }),
  };
}

/** DEVOLUÇÃO: o que voltou -> NF-e 55 de ENTRADA CFOP 1949, finalidade 4,
 *  referenciando a chave da remessa.
 *  BLOCO 257 — tipoDocumento 0 (tpNF = entrada): a mercadoria VOLTA ao
 *  estabelecimento; emitir como saída rejeita na SEFAZ
 *  ("Rejeicao: CFOP de entrada para NF-e de saida" — rejeição 662). */
export function montarInputDevolucaoCarga(opts: {
  itens: ItemCargaFiscal[];
  emitente: EmitenteCargaFiscal;
  vendedor: string;
  remessaNumero: string;
  remessaChave?: string;
}): NotaEspecialInput {
  return {
    tipo: 'LIVRE',
    natureza: NATUREZA_DEVOLUCAO_REMESSA,
    finalidade: 4,
    cfopAutoUf: true,
    presenca: 9,
    tipoDocumento: 0,
    destinatario: destinatarioDaEmpresa(opts.emitente),
    itens: itensParaNota(opts.itens, CFOP_DEVOLUCAO_REMESSA, '900'),
    pagamentoForma: '90',
    ...(opts.remessaChave ? { refNfe: opts.remessaChave } : {}),
    informacoes: informacoesDevolucaoCarga(opts.vendedor, opts.remessaNumero, opts.emitente?.uf),
  };
}

// ---------------------------------------------------------------------------
// RESUMO DA DEVOLUÇÃO — carregado × vendido × devolve
// ---------------------------------------------------------------------------

export interface ResumoDevolucaoItem {
  produtoId: string;
  nome: string;
  valorUnitario: number;
  /** Carregado CONSOLIDADO (soma de TODAS as remessas da jornada). */
  carregado: number;
  /** Vendido na jornada (NF-e 5102 — vendas do vendedor desde a 1a remessa). */
  vendido: number;
  /** Devolve = max(0, carregado - vendido) — default do modal (editável). */
  devolve: number;
  /** BLOCO 216: de qual remessa sai cada caixa devolvida (ref/numero + qtd). */
  porRemessa: { id: string; ref: string; numero: string; qtd: number; chave: string }[];
}

/**
 * BLOCO 216 — RESUMO CONSOLIDADO DE VÁRIAS REMESSAS DA MESMA JORNADA:
 * "gero 50 cx no dia 1, mais 50 no dia 10, mais 50 no dia 20; vendeu 50 —
 * o sistema traz que sobrou 100 e QUIS são, pronto para devolver".
 * Consome as remessas da jornada na ordem (mais antiga primeiro) — a devolução
 * "sai" primeiro das remessas antigas e a NF-e de entrada referencia TODAS.
 */
export function resumoDevolucaoConsolidada(opts: {
  remessas: { id: string; ref: string; numero: string; chave: string; itens: ItemCargaFiscal[] }[];
  vendidos: Map<string, number>;
}): ResumoDevolucaoItem[] {
  const porProduto = new Map<string, ResumoDevolucaoItem>();
  // Consumo de vendido na ordem das remessas (antiga consome primeiro) —
  // `consumido` guarda o TOTAL vendido do produto na jornada (soma das fatias),
  // porque o vendido nunca pode "zerar" na última remessa.
  const restanteVendido = new Map<string, number>();
  for (const [pid, qtd] of opts.vendidos.entries()) restanteVendido.set(pid, qtd);
  const consumido = new Map<string, number>();

  for (const rem of opts.remessas) {
    for (const it of rem.itens) {
      const atual = porProduto.get(it.produtoId);
      const qtd = Math.max(0, it.quantidade);
      const carregado = (atual?.carregado || 0) + qtd;
      const restante = Math.max(0, restanteVendido.get(it.produtoId) || 0);
      const consome = Math.min(qtd, restante);
      restanteVendido.set(it.produtoId, restante - consome);
      consumido.set(it.produtoId, (consumido.get(it.produtoId) || 0) + consome);
      const vendidoTotal = consumido.get(it.produtoId) || 0;
      const porRemessa = atual?.porRemessa || [];
      const slot = porRemessa.find(p => p.id === rem.id);
      if (slot) slot.qtd += qtd;
      else porRemessa.push({ id: rem.id, ref: rem.ref, numero: rem.numero, chave: rem.chave, qtd });
      porProduto.set(it.produtoId, {
        produtoId: it.produtoId,
        nome: atual?.nome || it.nome,
        valorUnitario: atual?.valorUnitario ?? it.valorUnitario,
        carregado,
        vendido: Math.min(vendidoTotal, carregado),
        devolve: Math.max(0, carregado - vendidoTotal),
        porRemessa,
      });
    }
  }
  return Array.from(porProduto.values());
}

/** Total consolidado que sobrou (unidades) — "sobrou 100 cx". */
export function totalSobrouUnidades(resumo: ResumoDevolucaoItem[]): number {
  return resumo.reduce((a, it) => a + it.devolve, 0);
}

/** Total da remessa/devolução (itens × valor). */
export function totalItensCarga(itens: ItemCargaFiscal[]): number {
  return round2Safe(itens.reduce((a, it) => a + Math.max(0, it.quantidade) * Math.max(0, it.valorUnitario), 0));
}
