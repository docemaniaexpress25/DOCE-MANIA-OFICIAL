import { NextResponse } from 'next/server';
import { getServiceClient } from '@/lib/serverSupabase';
import { lerArquivoNota, coletarArquivosNota, caminhoArquivo, gravarNoStorage, invalidaPresenca, MIME_HTML } from '@/lib/focusArquivos';
import { FocusDoc } from '@/lib/focusNfe';
// BLOCO 277 — DANFE A4 no LAYOUT CLÁSSICO OFICIAL: as notas importadas por XML
// já arquivadas com o DANFE simplificado antigo são REGERADAS no primeiro
// download (o XML autorizado fica no nosso storage) — o dono vê o leiaute
// clássico (modelo da Focus) em TODA NF-e A4, sem ação manual.
// BLOCO 278 — o dono "achou uma nota e não mudou o layout" (nota 309 emitida
// PELO APP): o PDF da FOCUS hoje sai com o LEIAUTE NOVO da Focus (IBS/CBS/IS —
// reforma tributária) e não o antigo que ele quer como oficial. A partir de
// agora TODA NF-e (modelo 55) em A4 é GERADA DO XML no leiaute clássico
// (danfeA4.ts) — o PDF da Focus deixa de ser servido para NF-e e vira
// APENAS o fallback quando o XML não existe/não parseia (nunca fica sem nota).
import { gerarDanfeA4DeXml, MARCADOR_DANFE_A4_CLASSICO } from '@/lib/danfeA4';

/**
 * SERVE O PDF (DANFE) E O XML ARQUIVADOS NO NOSSO SISTEMA — lógica única usada
 * por DUAS portas de saída:
 *  - GET /api/notas-arquivo        (sessão ADMIN/vendedor — portal e app)
 *  - GET /api/notas-compartilhar   (token assinado — link de WhatsApp p/ o cliente)
 *
 * Fluxo: 1) procura no NOSSO storage; 2) não tem? busca na Focus na hora e
 * ARQUIVA (a próxima chamada já sai do nosso sistema); 3) erro claro.
 */

export type TipoServe = 'pdf' | 'xml' | 'xml-cancelamento';

function nomeSeguro(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9._ -]/g, '')
    .replace(/\s+/g, '-')
    .slice(0, 60)
    .replace(/^-+|-+$/g, '');
}

function resposta(a: { bytes: Buffer; contentType: string; ext: 'pdf' | 'html' | 'xml' }, prefixo: string, numero: string, cliente: string): NextResponse {
  const rotulo = prefixo.toUpperCase();
  const quem = cliente ? `-${nomeSeguro(cliente)}` : '';
  const nome = `${rotulo}${numero ? `-${numero}` : ''}${quem}.${a.ext}`;
  const body = new Uint8Array(a.bytes);
  return new NextResponse(body, {
    status: 200,
    headers: {
      'Content-Type': a.contentType,
      'Content-Disposition': `inline; filename="${nome}"`,
      'Cache-Control': 'private, max-age=60',
    },
  });
}

async function nomeCliente(client_id: string | null): Promise<{ cliente: string }> {
  if (!client_id) return { cliente: '' };
  try {
    const { data } = await getServiceClient().from('clients').select('nome_fantasia, nome, razao_social').eq('id', client_id).single();
    const c = (data || {}) as Record<string, unknown>;
    return { cliente: String(c.nome_fantasia || c.nome || c.razao_social || '') };
  } catch {
    return { cliente: '' };
  }
}

// -----------------------------------------------------------------
// BLOCO 278 — DANFE A4 CLÁSSICO PARA TODA NF-e (modelo 55): ordem de
// tentativa — 1) HTML clássico já arquivado (marcador do 277) é servido
// direto (idempotente); 2) XML no nosso storage → gera o clássico e
// arquiva por cima do .html; 3) sem XML local → coleta na Focus agora
// (arquiva XML/PDF/cancelamento) e gera. Qualquer falha devolve null e
// o chamador cai no fluxo antigo (PDF da Focus) — o dono nunca fica sem
// nota. NFC-e (cupom) não entra nesta regra.
// -----------------------------------------------------------------
async function servirDanfeA4Classico(
  doc: FocusDoc,
  ref: string,
  numero: string,
  client_id: string | null,
): Promise<NextResponse | null> {
  try {
    const caminhoHtml = caminhoArquivo(doc, ref, 'pdf', 'html');
    // 1. HTML clássico arquivado de um download anterior → serve direto
    const htmlAtual = await lerArquivoNota(caminhoHtml);
    if (htmlAtual && htmlAtual.bytes.toString('utf8').includes(MARCADOR_DANFE_A4_CLASSICO)) {
      const { cliente } = await nomeCliente(client_id);
      return resposta({ bytes: htmlAtual.bytes, contentType: htmlAtual.contentType || MIME_HTML, ext: 'html' }, 'NFe', numero, cliente);
    }
    // 2. XML no nosso sistema → gera o clássico e arquiva por cima do .html
    let xmlLocal = await lerArquivoNota(caminhoArquivo(doc, ref, 'xml'));
    if (!xmlLocal) {
      // 3. sem XML no sistema → busca na Focus agora (arquiva xml/pdf/can)
      const coleta = await coletarArquivosNota(doc, ref);
      invalidaPresenca();
      if (coleta.ok && !coleta.semArquivo) {
        xmlLocal = await lerArquivoNota(caminhoArquivo(doc, ref, 'xml'));
      }
    }
    if (xmlLocal) {
      const cnpjConta = (process.env.FOCUS_NFE_CNPJ || '').replace(/\D/g, '');
      const novo = gerarDanfeA4DeXml(xmlLocal.bytes.toString('utf8'), cnpjConta);
      if (novo) {
        const bytes = Buffer.from(novo, 'utf8');
        await gravarNoStorage(caminhoHtml, bytes, MIME_HTML);
        invalidaPresenca();
        const { cliente } = await nomeCliente(client_id);
        return resposta({ bytes, contentType: MIME_HTML, ext: 'html' }, 'NFe', numero, cliente);
      }
    }
  } catch { /* clássico é best-effort — o chamador cai no fluxo antigo */ }
  return null;
}

/** 1º nosso storage, 2º Focus (arquivando), 3º erro claro. */
export async function respostaArquivoNota(
  doc: FocusDoc,
  ref: string,
  tipo: TipoServe,
  numero: string,
  client_id: string | null,
): Promise<NextResponse> {
  // -----------------------------------------------------------------
  // BLOCO 278 — TODA NF-e A4 sai no LEIAUTE CLÁSSICO OFICIAL gerado do
  // XML autorizado (o dono quer o layout antigo em TODAS as NFe A4 — a
  // nota 309 emitida pelo app ainda vinha com o leiaute NOVO da Focus,
  // IBS/CBS/IS). O PDF da Focus vira APENAS o fallback (XML ausente ou
  // ilegível). NFC-e (modelo 65, cupom) segue o fluxo antigo.
  // -----------------------------------------------------------------
  if (tipo === 'pdf' && doc === 'nfe') {
    const classico = await servirDanfeA4Classico(doc, ref, numero, client_id);
    if (classico) return classico;
  }

  // 1. NOSSO sistema (pdf tenta .pdf e depois .html do DANFCe)
  const candidatos: string[] = [];
  if (tipo === 'pdf') candidatos.push(caminhoArquivo(doc, ref, 'pdf', 'pdf'), caminhoArquivo(doc, ref, 'pdf', 'html'));
  else if (tipo === 'xml') candidatos.push(caminhoArquivo(doc, ref, 'xml'));
  else candidatos.push(caminhoArquivo(doc, ref, 'xml-cancelamento'));

  for (const c of candidatos) {
    const a = await lerArquivoNota(c);
    if (a) {
      const { cliente } = await nomeCliente(client_id);
      return resposta(a, doc === 'nfce' ? 'NFCe' : 'NFe', numero, cliente);
    }
  }
  // 2. Focus agora + arquiva (o proximo download ja e local)
  const coleta = await coletarArquivosNota(doc, ref);
  invalidaPresenca();
  if (!coleta.ok) {
    return NextResponse.json({ ok: false, erro: `Falha ao buscar na Focus NFe: ${coleta.motivo || 'erro desconhecido'}` }, { status: 502 });
  }
  if (coleta.semArquivo) {
    return NextResponse.json({ ok: false, erro: `Nota ${coleta.status || 'processando'} — sem arquivo na SEFAZ ainda.` }, { status: 409 });
  }
  for (const c of candidatos) {
    const a = await lerArquivoNota(c);
    if (a) {
      const { cliente } = await nomeCliente(client_id);
      return resposta(a, doc === 'nfce' ? 'NFCe' : 'NFe', coleta.numero || numero, cliente);
    }
  }
  return NextResponse.json({ ok: false, erro: 'Arquivo nao disponivel nem no sistema nem na Focus. Consulte a nota e tente de novo.' }, { status: 404 });
}
