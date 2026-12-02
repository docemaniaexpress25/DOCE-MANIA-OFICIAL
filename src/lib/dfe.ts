/**
 * BLOCO 261 — SEFAZ DFe DIRETO (CAMINHO B) — entrada automática de notas de
 * COMPRA com o certificado digital A1 do dono, sem depender de Spedy/Focus.
 *
 * Pedido do dono: "vamos ao caminho B para automatizar a entrada de notas...
 * precisa vincular os produtos que chegam ao que já existem... app deve
 * informar que chegou nova nota... as notas de entrada não precisam puxar
 * validade... deixe pronto".
 *
 * CANAL OFICIAL E GRATUITO: NFeDistribuicaoDFe ("Consulta Destinatário") —
 * o mesmo serviço que todo ERP usa para receber compras. Autenticação é o
 * certificado A1 no próprio handshake TLS (o XML da consulta NÃO é assinado).
 *
 * FLUXO POR RODADA (executarSyncDfe):
 *   1) consNSU(ult_nsu)  → SEFAZ devolve até 50 documentos (resNFe/procNFe)
 *      com NSU > cursor; resumos vão para a fila dfe_resumos; procNFe (XML
 *      completo) já entra direto na esteira do Bloco 95.
 *   2) drenagem: para até 12 chaves pendentes, consChNFe busca o XML COMPLETO
 *      → parseXmlNfe → xml_importacoes (origem 'SEFAZ_DFE') + xml_itens.
 *   3) VINCULAÇÃO AUTOMÁTICA: EAN idêntico no catálogo OU código do fornecedor
 *      já vinculado antes (dfe_vinculos, semeado do histórico xml_itens) —
 *      item nasce VINCULADO ao produto existente; o resto fica na fila.
 *   4) AVISO: notificacao para os ADMINs ("chegou nota nova").
 *   VALIDADE: fora de escopo (não puxa lote/validade — pedido do dono).
 *
 * LIMITES DE SEGURANÇA: 1 chamada consNSU + até 12 consChNFe por rodada
 * (cortesia com a SEFAZ e com o timeout do serverless); ult_nsu SÓ avança
 * depois que os resumos estão gravados (nunca perde nota).
 *
 * AMBIENTES: 1 = produção (nfe.fazenda.gov.br), 2 = homologação (hom.).
 */

import { unzipSync, gunzipSync } from 'fflate';
import type * as forgeMod from 'node-forge';
import { getServiceClient } from '@/lib/serverSupabase';
import { parseXmlNfe } from '@/lib/xmlCompra';
import { avisarNotasEntradaNova } from '@/lib/notificacoes';
import { hasXmlCestColumn } from '@/lib/serverSchema';

type Db = ReturnType<typeof getServiceClient>;

const NS_NFE = 'http://www.portalfiscal.inf.br/nfe';
const ENDPOINTS: Record<number, string> = {
  1: 'https://nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx',
  2: 'https://hom.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx',
};
const THROTTLE_MS = 4 * 60 * 1000; // sync automático no máximo 1x a cada 4 min
const MAX_DRENAGEM = 12;           // chaves com XML buscado por rodada
const MAX_TENTATIVAS_XML = 3;      // após 3 falhas de consChNFe → SEM_XML
const pad15 = (n: number | bigint) => String(BigInt(n || 0)).padStart(15, '0');

export interface DfeConfigRow {
  id: number;
  cnpj: string | null;
  pfx: string | null;
  senha: string | null;
  tp_amb: number;
  cuf_autor: string;
  ult_nsu: number;
  ativo: boolean;
  cert_subject: string | null;
  cert_validade: string | null;
  ultima_sincro: string | null;
}

export interface CertInfo {
  subject: string;
  validade: string;
  diasParaVencer: number;
}

export interface SyncResultado {
  ok: boolean;
  motivo?: 'NAO_CONFIGURADO' | 'MUITO_RECENTE' | 'SEFAZ_ERRO' | 'EXCECAO';
  mensagem?: string;
  novasNotas?: number;
  itens?: number;
  autoVinculados?: number;
  pendentesXml?: number;
  nsuFinal?: number;
  cStat?: number;
  xMotivo?: string;
  erros?: string[];
}

// ---------------------------------------------------------------------------
// CERTIFICADO A1 (.pfx) → PEM (node-forge, JS puro — roda em serverless)
// ---------------------------------------------------------------------------
export async function extrairCertPem(pfxBase64: string, senha: string): Promise<{ certPem: string; keyPem: string; info: CertInfo }> {
  const forge = await import('node-forge');
  const der = forge.util.decode64(String(pfxBase64 || '').trim());
  const asn1 = forge.asn1.fromDer(der);
  let p12: forgeMod.pkcs12.Pkcs12Pfx;
  try {
    p12 = forge.pkcs12.pkcs12FromAsn1(asn1, false, String(senha || ''));
  } catch (e) {
    const msg = String((e as Error)?.message || e || '');
    if (/decrypt|mac|password|senha/i.test(msg)) {
      throw new Error('SENHA_INVALIDA: a senha do certificado não confere.');
    }
    throw new Error(`PFX_INVALIDO: ${msg}`);
  }
  const keyBags = p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag });
  const keyBag = (keyBags[forge.pki.oids.pkcs8ShroudedKeyBag] || [])[0];
  if (!keyBag?.key) throw new Error('PFX_SEM_CHAVE: o arquivo não tem a chave privada (exporte o A1 completo).');
  const certBags = p12.getBags({ bagType: forge.pki.oids.certBag });
  const certes = (certBags[forge.pki.oids.certBag] || []).map((b) => b.cert).filter(Boolean) as forgeMod.pki.Certificate[];
  if (certes.length === 0) throw new Error('PFX_SEM_CERT: o arquivo não tem o certificado.');
  // 1º cert = entidade; o resto (cadeia ICP-Brasil) vai junto no PEM e na âncora
  // de confiança (nós só falamos com a SEFAZ, então confiar na cadeia própria
  // é seguro e resolve raízes ICP-Brasil que não estão no pacote do Node).
  const entidade = certes[0];
  const cadeia = certes.map((c) => forge.pki.certificateToPem(c)).join('\n');
  const notAfter = entidade.validity.notAfter;
  const diasParaVencer = Math.floor((notAfter.getTime() - Date.now()) / 86400000);
  const certPem = `${forge.pki.certificateToPem(entidade)}\n${cadeia}`;
  const keyPem = forge.pki.privateKeyToPem(keyBag.key);
  return {
    certPem,
    keyPem,
    info: {
      subject: entidade.subject.getField('CN')?.value || String(entidade.subject.attributes.map((a) => `${a.shortName}=${a.value}`).join(', ')),
      validade: notAfter.toISOString(),
      diasParaVencer,
    },
  };
}

// ---------------------------------------------------------------------------
// XML da consulta (distDFeInt) — NÃO é assinado; a autenticação é o cert no TLS
// ---------------------------------------------------------------------------
export function montarDistDFeInt(o: { tpAmb: number; cufAutor: string; cnpj: string; consNSU?: string; consChNFe?: string }): string {
  const alvo = o.consChNFe
    ? `<consChNFe><chNFe>${o.consChNFe}</chNFe></consChNFe>`
    : `<consNSU><NSU>${o.consNSU || pad15(0)}</NSU></consNSU>`;
  return `<distDFeInt versao="1.01" xmlns="${NS_NFE}">` +
    `<tpAmb>${o.tpAmb === 2 ? 2 : 1}</tpAmb>` +
    `<cUFAutor>${String(o.cufAutor || '43').replace(/\D/g, '').padStart(2, '0')}</cUFAutor>` +
    `<CNPJ>${String(o.cnpj || '').replace(/\D/g, '')}</CNPJ>` +
    `${alvo}` +
    `</distDFeInt>`;
}

// ---------------------------------------------------------------------------
// SOAP 1.2 com mTLS — resposta vem com docZip (base64 de ZIP contendo os XMLs)
// ---------------------------------------------------------------------------
interface ChamadaDfe {
  ok: boolean;
  erro?: string;
  retXml?: string;
  httpStatus?: number;
}

export async function chamarDfe(cfg: DfeConfigRow, corpoDfeInt: string): Promise<ChamadaDfe> {
  const url = ENDPOINTS[cfg.tp_amb === 2 ? 2 : 1];
  if (!url) return { ok: false, erro: 'Ambiente da SEFAZ inválido.' };
  let pem: { certPem: string; keyPem: string };
  try {
    pem = await extrairCertPem(cfg.pfx || '', cfg.senha || '');
  } catch (e) {
    return { ok: false, erro: (e as Error).message };
  }
  const httpsMod = await import('node:https');
  const https = httpsMod.default;
  const envelope =
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ` +
    `xmlns:xsd="http://www.w3.org/2001/XMLSchema" ` +
    `xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">` +
    `<soap12:Body>` +
    `<nfeDistDFeInteresse xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe">` +
    `<nfeDadosMsg>${corpoDfeInt}</nfeDadosMsg>` +
    `</nfeDistDFeInteresse>` +
    `</soap12:Body>` +
    `</soap12:Envelope>`;

  return new Promise<ChamadaDfe>((resolve) => {
    let settled = false;
    const done = (r: ChamadaDfe) => { if (!settled) { settled = true; resolve(r); } };
    try {
      const u = new URL(url);
      const agente = new https.Agent({
        cert: pem.certPem,
        key: pem.keyPem,
        ca: pem.certPem, // cadeia ICP-Brasil extraída do próprio A1
        rejectUnauthorized: true,
        keepAlive: false,
      });
      const req = https.request(
        {
          hostname: u.hostname,
          path: u.pathname,
          method: 'POST',
          agent: agente,
          timeout: 25000,
          headers: {
            'Content-Type': 'application/soap+xml; charset=utf-8; action="http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe/nfeDistDFeInteresse"',
            'Content-Length': String(Buffer.byteLength(envelope, 'utf8')),
            'Accept-Encoding': 'identity',
            'User-Agent': 'DoceMania-DFe/261',
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            let body = Buffer.concat(chunks);
            if (String(res.headers['content-encoding'] || '').includes('gzip')) {
              try { body = Buffer.from(gunzipSync(new Uint8Array(body))); } catch { /* segue cru */ }
            }
            const texto = body.toString('utf8');
            if (res.statusCode && res.statusCode >= 400) {
              const m = /<faultstring>([\s\S]*?)<\/faultstring>/i.exec(texto);
              done({ ok: false, httpStatus: res.statusCode, erro: `SEFAZ HTTP ${res.statusCode}: ${m ? m[1] : texto.slice(0, 300)}` });
              return;
            }
            const ret = /<retDistDFeInt[\s\S]*?<\/retDistDFeInt>/i.exec(texto);
            if (!ret) {
              done({ ok: false, httpStatus: res.statusCode, erro: 'SEFAZ respondeu sem retDistDFeInt (envelope inesperado).' });
              return;
            }
            done({ ok: true, retXml: ret[0], httpStatus: res.statusCode });
          });
        },
      );
      req.on('timeout', () => { req.destroy(new Error('SEFAZ não respondeu em 25s.')); });
      req.on('error', (err: Error) => {
        const msg = String(err?.message || err);
        done({ ok: false, erro: /ECONNRESET|self-signed|handshake|certificate|DEPTH_ZERO|unable to verify/i.test(msg)
          ? `SEFAZ recusou o certificado (${msg.slice(0, 160)}) — confira o A1 e a senha.`
          : `Falha de rede na SEFAZ: ${msg.slice(0, 200)}` });
      });
      req.write(envelope, 'utf8');
      req.end();
    } catch (e) {
      done({ ok: false, erro: `Erro montando a chamada SEFAZ: ${(e as Error).message}` });
    }
  });
}

// ---------------------------------------------------------------------------
// Parser leve do retDistDFeInt (regex — padrão casa, xmlCompra também usa)
// ---------------------------------------------------------------------------
export interface RetDistribuicao {
  cStat: number;
  xMotivo: string;
  ultNSU: number;
  maxNSU: number;
  docs: { nsu: number; schema: string; tipo: 'resNFe' | 'procNFe' | 'evento' | 'outro'; xml: string }[];
}

export function parseRetDistDFe(retXml: string): RetDistribuicao {
  const num = (tag: string) => Number((new RegExp(`<${tag}>(\\d+)</${tag}>`, 'i').exec(retXml) || [])[1] || 0);
  const txt = (tag: string) => (new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i').exec(retXml) || [])[1] || '';
  const docs: RetDistribuicao['docs'] = [];
  const re = /<docZip\s+([^>]*)>([\s\S]*?)<\/docZip>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(retXml))) {
    const attrs = m[1];
    const nsu = Number(/NSU="(\d+)"/i.exec(attrs)?.[1] || 0);
    const schema = String(/schema="([^"]+)"/i.exec(attrs)?.[1] || '');
    // docZip = base64 de ZIP com 1 XML dentro
    let xml = '';
    try {
      const aberto = unzipSync(new Uint8Array(Buffer.from(m[2].trim(), 'base64')));
      const primeiro = Object.keys(aberto)[0];
      xml = Buffer.from(aberto[primeiro]).toString('utf8');
    } catch { xml = ''; }
    const raiz = /<(\w+)[\s>]/.exec(xml)?.[1] || '';
    const tipo: RetDistribuicao['docs'][number]['tipo'] = /^resNFe/i.test(raiz) || /^resNFe/i.test(schema)
      ? 'resNFe'
      : /^procNFe/i.test(raiz) || /^procNFe/i.test(schema)
        ? 'procNFe'
        : /Evento/i.test(raiz) || /Evento/i.test(schema)
          ? 'evento'
          : 'outro';
    docs.push({ nsu, schema, tipo, xml });
  }
  return {
    cStat: num('cStat'),
    xMotivo: txt('xMotivo'),
    ultNSU: num('ultNSU'),
    maxNSU: num('maxNSU'),
    docs,
  };
}

/** Resumo resNFe (o XML completo vem depois, por chave). */
export interface ResumoNFe {
  chave: string;
  nsu: number;
  emitCnpj: string;
  emitNome: string;
  numero: string;
  serie: string;
  dataEmissao: string;
  valorTotal: number;
}

export function parseResNFe(xml: string): ResumoNFe | null {
  const pega = (tag: string) => (new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i').exec(xml) || [])[1]?.trim() || '';
  const chave = pega('chNFe');
  if (!chave) return null;
  const dhEmi = pega('dhEmi') || pega('dEmi');
  return {
    chave,
    nsu: Number(pega('NSU') || 0),
    emitCnpj: pega('CNPJ'),
    emitNome: pega('xNome'),
    numero: pega('nNF'),
    serie: pega('serie'),
    dataEmissao: dhEmi ? dhEmi.slice(0, 10) : '',
    valorTotal: Number(pega('vNF')) || 0,
  };
}

// ---------------------------------------------------------------------------
// CONFIG (linha única) — load/save mascarado nunca sai daqui
// ---------------------------------------------------------------------------
export async function carregarConfigDfe(db: Db): Promise<DfeConfigRow | null> {
  const { data, error } = await db.from('dfe_config').select('*').eq('id', 1).maybeSingle();
  if (error) throw error;
  return (data as unknown as DfeConfigRow) || null;
}

export async function salvarConfigDfe(
  db: Db,
  entrada: { cnpj?: string; pfxBase64?: string; senha?: string; tpAmb?: number; cufAutor?: string }
): Promise<{ ok: boolean; erro?: string; certInfo?: CertInfo }> {
  const atual = await carregarConfigDfe(db);
  if (!atual) return { ok: false, erro: 'Tabela dfe_config ausente — rode sql/bloco261_dfe_notas_entrada.sql.' };
  const cnpj = String(entrada.cnpj ?? atual.cnpj ?? '').replace(/\D/g, '');
  if (cnpj.length !== 14) return { ok: false, erro: 'CNPJ do destinatário deve ter 14 dígitos.' };
  const pfxBase64 = String(entrada.pfxBase64 || '').trim();
  const senha = String(entrada.senha || '');
  const pfxFinal = pfxBase64 || atual.pfx;
  const senhaFinal = senha || atual.senha;
  let certInfo: CertInfo | undefined;
  if (pfxBase64 || senha) {
    if (!pfxFinal || !senhaFinal) return { ok: false, erro: 'Certificado (.pfx) e senha são obrigatórios.' };
    try {
      certInfo = (await extrairCertPem(pfxFinal, senhaFinal)).info;
    } catch (e) {
      return { ok: false, erro: (e as Error).message };
    }
  }
  const tpAmb = entrada.tpAmb === 2 ? 2 : 1;
  const cufAutor = String(entrada.cufAutor || atual.cuf_autor || '43').replace(/\D/g, '').padStart(2, '0').slice(0, 2) || '43';
  const { error } = await db.from('dfe_config').update({
    cnpj,
    ...(pfxBase64 ? { pfx: pfxBase64 } : {}),
    ...(senha ? { senha } : {}),
    tp_amb: tpAmb,
    cuf_autor: cufAutor,
    cert_subject: certInfo?.subject ?? atual.cert_subject,
    cert_validade: certInfo?.validade ?? atual.cert_validade,
    ativo: true,
    atualizado_em: new Date().toISOString(),
  }).eq('id', 1);
  if (error) return { ok: false, erro: `Falha gravando a config: ${error.message}` };
  return { ok: true, certInfo };
}

// ---------------------------------------------------------------------------
// TESTE de conexão (botão TESTAR) — uma consulta consNSU real
// ---------------------------------------------------------------------------
export async function testeConexaoDfe(): Promise<SyncResultado> {
  const db = getServiceClient();
  const cfg = await carregarConfigDfe(db);
  if (!cfg || !cfg.pfx || !cfg.senha) return { ok: false, motivo: 'NAO_CONFIGURADO', mensagem: 'Certificado não configurado ainda.' };
  const chamada = await chamarDfe(cfg, montarDistDFeInt({ tpAmb: cfg.tp_amb, cufAutor: cfg.cuf_autor, cnpj: cfg.cnpj || '', consNSU: pad15(cfg.ult_nsu) }));
  if (!chamada.ok) return { ok: false, motivo: 'SEFAZ_ERRO', mensagem: chamada.erro };
  const ret = parseRetDistDFe(chamada.retXml || '');
  return { ok: true, cStat: ret.cStat, xMotivo: ret.xMotivo, nsuFinal: ret.maxNSU, pendentesXml: undefined };
}

// ---------------------------------------------------------------------------
// VINCULAÇÃO AUTOMÁTICA — o coração do pedido do dono:
// "precisa vincular os produtos que chegam ao que já existem"
//   1) EAN idêntico no catálogo → match certo;
//   2) código do fornecedor já vinculado antes (dfe_vinculos + histórico de
//      xml_itens do mesmo emitente) → match herdado;
//   3) nada disso → fica PENDENTE na fila (dono vincula na aba XML → Produtos).
// ---------------------------------------------------------------------------
async function carregarMapasVinculo(db: Db, emitCnpj: string) {
  const porEan = new Map<string, string>();
  const porCodigo = new Map<string, string>();
  const { data: prods } = await db.from('products').select('id, nome, ean');
  for (const p of (prods || []) as Record<string, unknown>[]) {
    const ean = String(p.ean || '').replace(/\D/g, '');
    if (ean && p.id) porEan.set(ean, String(p.id));
  }
  const { data: vinculos } = await db.from('dfe_vinculos').select('c_prod, ean, produto_id').eq('fornecedor_cnpj', emitCnpj);
  for (const v of (vinculos || []) as Record<string, unknown>[]) {
    const cod = String(v.c_prod || '').trim();
    if (cod && v.produto_id) porCodigo.set(cod, String(v.produto_id));
  }
  // herda do histórico de vinculações manuais do MESMO fornecedor (xml_itens)
  const { data: historico } = await db
    .from('xml_itens')
    .select('c_prod, produto_id, xml_importacoes!inner(emit_cnpj)')
    .not('produto_id', 'is', null)
    .eq('xml_importacoes.emit_cnpj', emitCnpj)
    .limit(2000);
  for (const h of (historico || []) as Record<string, unknown>[]) {
    const cod = String(h.c_prod || '').trim();
    if (cod && h.produto_id && !porCodigo.has(cod)) porCodigo.set(cod, String(h.produto_id));
  }
  return { porEan, porCodigo };
}

/** Semeia/renova a memória de vinculação quando o dono (ou o auto) vincula. */
export async function registrarVinculoDfe(db: Db, emitCnpj: string, cProd: string, ean: string | null, produtoId: string): Promise<void> {
  if (!emitCnpj || !cProd || !produtoId) return;
  await db.from('dfe_vinculos').upsert(
    { fornecedor_cnpj: emitCnpj, c_prod: cProd, ean: ean || null, produto_id: produtoId },
    { onConflict: 'fornecedor_cnpj,c_prod' },
  );
}

async function autoVincularItens(
  db: Db,
  importacaoId: string,
  emitCnpj: string,
  mapas: { porEan: Map<string, string>; porCodigo: Map<string, string> }
): Promise<number> {
  const { data: itens } = await db.from('xml_itens').select('id, c_prod, c_ean').eq('importacao_id', importacaoId).eq('status', 'PENDENTE');
  let vinculados = 0;
  for (const it of (itens || []) as Record<string, unknown>[]) {
    const ean = String(it.c_ean || '').replace(/\D/g, '');
    const cod = String(it.c_prod || '').trim();
    const produtoId = (ean && mapas.porEan.get(ean)) || (cod && mapas.porCodigo.get(cod)) || null;
    if (!produtoId) continue;
    const { error } = await db.from('xml_itens').update({ produto_id: produtoId, status: 'VINCULADO' }).eq('id', it.id);
    if (!error) {
      vinculados++;
      if (cod) mapas.porCodigo.set(cod, produtoId);
      await registrarVinculoDfe(db, emitCnpj, cod, ean || null, produtoId);
    }
  }
  return vinculados;
}

// ---------------------------------------------------------------------------
// INGESTÃO — grava o XML completo na MESMA esteira validada do Bloco 95
// ---------------------------------------------------------------------------
async function ingestNotaDfe(db: Db, xmlTexto: string, mapas: { porEan: Map<string, string>; porCodigo: Map<string, string> }): Promise<{ ok: boolean; motivo?: string; itens?: number; autoVinculados?: number }> {
  const parse = parseXmlNfe(xmlTexto);
  if (!parse.ok || !parse.nota) return { ok: false, motivo: parse.erro || 'XML não parseado' };
  const { data: existente } = await db.from('xml_importacoes').select('id').eq('chave', parse.nota.chave).maybeSingle();
  if (existente) return { ok: true, motivo: 'JA_EXISTIA', itens: 0, autoVinculados: 0 };
  const comCest = await hasXmlCestColumn();
  const { data: impRow, error: eImp } = await db
    .from('xml_importacoes')
    .insert({
      chave: parse.nota.chave,
      origem: 'SEFAZ_DFE',
      emit_cnpj: parse.nota.emitCnpj,
      emit_nome: parse.nota.emitNome,
      emit_ie: parse.nota.emitIe,
      numero: parse.nota.numero,
      serie: parse.nota.serie,
      data_emissao: parse.nota.dataEmissao || null,
      valor_total: parse.nota.valorTotal,
      qtd_itens: parse.nota.itens.length,
      xml_text: xmlTexto,
    })
    .select('id')
    .single();
  if (eImp || !impRow) return { ok: false, motivo: `gravação: ${eImp?.message || 'sem retorno'}` };
  const importacaoId = String((impRow as Record<string, unknown>).id);
  const linhas = parse.nota.itens.map((it) => ({
    importacao_id: importacaoId,
    c_prod: it.cProd,
    c_ean: it.cEAN,
    x_prod: it.xProd,
    ncm: it.ncm,
    ...(comCest && it.cest ? { cest: it.cest } : {}),
    cfop: it.cfop,
    unidade: it.uCom,
    quantidade: it.qCom,
    valor_unitario: it.vUnCom,
    valor_total: it.vProd,
    cst_icms: it.cstIcms,
    csosn_icms: it.csosnIcms,
    status: 'PENDENTE',
  }));
  if (linhas.length > 0) {
    const { error: eItens } = await db.from('xml_itens').insert(linhas);
    if (eItens) return { ok: false, motivo: `itens: ${eItens.message}` };
  }
  const autoVinculados = await autoVincularItens(db, importacaoId, parse.nota.emitCnpj, mapas);
  return { ok: true, itens: linhas.length, autoVinculados };
}

// ---------------------------------------------------------------------------
// ORQUESTRADOR — usado pelo cron da Vercel, pelo botão e pelo auto do app
// ---------------------------------------------------------------------------
export async function executarSyncDfe(opts: { force?: boolean } = {}): Promise<SyncResultado> {
  const db = getServiceClient();
  let cfg: DfeConfigRow | null = null;
  try {
    cfg = await carregarConfigDfe(db);
  } catch (e) {
    return { ok: false, motivo: 'EXCECAO', mensagem: `Banco sem dfe_config — rode sql/bloco261_dfe_notas_entrada.sql (${(e as Error).message.slice(0, 120)})` };
  }
  if (!cfg || !cfg.ativo || !cfg.pfx || !cfg.senha || !cfg.cnpj) {
    return { ok: false, motivo: 'NAO_CONFIGURADO', mensagem: 'Configure o certificado A1 na aba XML → Produtos (SEFAZ DFe).' };
  }
  if (!opts.force && cfg.ultima_sincro && Date.now() - new Date(cfg.ultima_sincro).getTime() < THROTTLE_MS) {
    return { ok: true, motivo: 'MUITO_RECENTE', novasNotas: 0, mensagem: 'Busca recente — aguarde alguns minutos ou toque BUSCAR AGORA.' };
  }

  const mapas = await carregarMapasVinculo(db, String(cfg.cnpj).replace(/\D/g, ''));
  const erros: string[] = [];
  let novasNotas = 0;
  let totalItens = 0;
  let totalAuto = 0;
  let nsuFinal = cfg.ult_nsu;
  let cStat: number | undefined;
  let xMotivo: string | undefined;

  // 1) varredura por NSU (resumos + eventuais XML completos que já vieram)
  const varredura = await chamarDfe(cfg, montarDistDFeInt({ tpAmb: cfg.tp_amb, cufAutor: cfg.cuf_autor, cnpj: cfg.cnpj, consNSU: pad15(cfg.ult_nsu) }));
  if (!varredura.ok) {
    return { ok: false, motivo: 'SEFAZ_ERRO', mensagem: varredura.erro };
  }
  const ret = parseRetDistDFe(varredura.retXml || '');
  cStat = ret.cStat;
  xMotivo = ret.xMotivo;
  if (ret.cStat === 138) {
    // persiste resumos ANTES de avançar o cursor (nunca perde nota)
    for (const doc of ret.docs) {
      if (doc.tipo === 'procNFe' && doc.xml) {
        const r = await ingestNotaDfe(db, doc.xml, mapas);
        if (r.ok && r.motivo !== 'JA_EXISTIA') { novasNotas++; totalItens += r.itens || 0; totalAuto += r.autoVinculados || 0; }
        else if (!r.ok) erros.push(`procNFe NSU ${doc.nsu}: ${r.motivo}`);
      } else if (doc.tipo === 'resNFe' && doc.xml) {
        const res = parseResNFe(doc.xml);
        if (!res) { erros.push(`resNFe NSU ${doc.nsu}: sem chave`); continue; }
        await db.from('dfe_resumos').upsert(
          {
            chave: res.chave,
            nsu: res.nsu || doc.nsu,
            emit_cnpj: res.emitCnpj,
            emit_nome: res.emitNome,
            numero: res.numero,
            serie: res.serie,
            data_emissao: res.dataEmissao,
            valor_total: res.valorTotal,
            xml_status: 'PENDENTE_XML',
          },
          { onConflict: 'chave' },
        );
      }
      // evento/procEvento (manifestação, cancelamento de fornecedor) → ignorado
    }
    nsuFinal = ret.ultNSU > cfg.ult_nsu ? ret.ultNSU : cfg.ult_nsu;
  } else if (ret.cStat === 137) {
    nsuFinal = ret.maxNSU > cfg.ult_nsu ? ret.maxNSU : cfg.ult_nsu; // em dia
  } else {
    return { ok: false, motivo: 'SEFAZ_ERRO', mensagem: `SEFAZ recusou: cStat ${ret.cStat} — ${ret.xMotivo}` };
  }

  // 2) drenagem da fila de resumos → XML completo por chave
  const { data: pendentes } = await db
    .from('dfe_resumos')
    .select('id, chave, tentativas')
    .eq('xml_status', 'PENDENTE_XML')
    .order('criado_em', { ascending: true })
    .limit(MAX_DRENAGEM);
  for (const pend of (pendentes || []) as Record<string, unknown>[]) {
    const chamada = await chamarDfe(cfg, montarDistDFeInt({ tpAmb: cfg.tp_amb, cufAutor: cfg.cuf_autor, cnpj: cfg.cnpj, consChNFe: String(pend.chave) }));
    const tentativas = Number(pend.tentativas || 0) + 1;
    let resolvido = false;
    if (chamada.ok) {
      const retCh = parseRetDistDFe(chamada.retXml || '');
      const proc = retCh.docs.find((d) => d.tipo === 'procNFe' && d.xml);
      if (proc) {
        const r = await ingestNotaDfe(db, proc.xml, mapas);
        if (r.ok) {
          resolvido = true;
          if (r.motivo !== 'JA_EXISTIA') { novasNotas++; totalItens += r.itens || 0; totalAuto += r.autoVinculados || 0; }
        } else {
          erros.push(`${String(pend.chave).slice(-8)}: ${r.motivo}`);
        }
      }
    } else {
      erros.push(`${String(pend.chave).slice(-8)}: ${chamada.erro?.slice(0, 120)}`);
    }
    if (resolvido) {
      await db.from('dfe_resumos').update({ xml_status: 'XML_OK', erro: null }).eq('id', pend.id);
    } else if (tentativas >= MAX_TENTATIVAS_XML) {
      await db.from('dfe_resumos').update({ xml_status: 'SEM_XML', tentativas, erro: 'SEFAZ não liberou o XML completo (resumo apenas).' }).eq('id', pend.id);
    } else {
      await db.from('dfe_resumos').update({ tentativas }).eq('id', pend.id);
    }
  }

  // 3) cursor + carimbo da rodada
  await db.from('dfe_config').update({ ult_nsu: nsuFinal, ultima_sincro: new Date().toISOString() }).eq('id', 1);

  // 4) fila restante (para a UI)
  const { count } = await db.from('dfe_resumos').select('id', { count: 'exact', head: true }).eq('xml_status', 'PENDENTE_XML');

  // 5) AVISO ao dono ("app deve informar que chegou nova nota")
  if (novasNotas > 0) {
    const { data: ultimas } = await db
      .from('xml_importacoes')
      .select('emit_nome, numero, valor_total')
      .eq('origem', 'SEFAZ_DFE')
      .order('criado_em', { ascending: false })
      .limit(novasNotas);
    await avisarNotasEntradaNova(db, {
      total: novasNotas,
      itens: totalItens,
      autoVinculados: totalAuto,
      notas: (ultimas || []) as Record<string, unknown>[],
      pendentesXml: Number(count || 0),
    });
  }

  return {
    ok: true,
    novasNotas,
    itens: totalItens,
    autoVinculados: totalAuto,
    pendentesXml: Number(count || 0),
    nsuFinal,
    cStat,
    xMotivo,
    erros: erros.slice(0, 5),
  };
}
