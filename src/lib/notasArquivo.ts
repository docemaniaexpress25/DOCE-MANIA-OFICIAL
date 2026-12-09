import { NextResponse } from 'next/server';
import { getServiceClient } from '@/lib/serverSupabase';
import { lerArquivoNota, coletarArquivosNota, caminhoArquivo, gravarNoStorage, invalidaPresenca, MIME_HTML } from '@/lib/focusArquivos';
import { FocusDoc } from '@/lib/focusNfe';
// BLOCO 280 — VOLTA AO LAYOUT ORIGINAL DO DANFE A4 (desfaz as ordens dos
// BLOCOS 277/278 — as DUAS mexidas que o dono mandou reverter): o dono comparou
// o modelo danfe.pdf (NF-e 263) com o que o sistema entregou depois delas e
// decidiu — "ache o commit correto tinhamos esse layout correto e vc mexeu 2
// vezes... precisa ser exatamente assim". O layout original EXATO é o PDF
// gerado pela FOCUS (é o mesmo arquivo do modelo anexo) e ele volta a ser
// servido PRIMEIRO em toda NF-e A4 (app, portal, WhatsApp e portal do cliente).
// O DANFE gerado do XML (danfeA4.ts) fica APENAS como fallback para notas SEM
// PDF nenhum: as importadas por XML de terceiro (ref = chave de 44 dígitos,
// não existem na Focus) e as notas do app sem arquivo disponível.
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
// BLOCO 280 — FLUXO DO PDF DA NF-e A4 NO LAYOUT ORIGINAL (desfaz a ordem do
// BLOCO 278): 1) PDF DA FOCUS arquivado → serve direto (o arquivo exato do
// modelo danfe.pdf aprovado pelo dono); 2) nota emitida pelo app sem PDF
// local → coleta na Focus AGORA (ARQUIVA O PDF ORIGINAL) e serve; 3) só
// quando não existe PDF nenhum — nota importada por XML de terceiro (ref =
// chave de 44 dígitos, nunca tem PDF na Focus) ou nota do app sem arquivo —
// cai no DANFE A4 CLÁSSICO gerado do XML autorizado (danfeA4.ts): HTML
// clássico arquivado (marcador do 277) serve direto e o velho DANFE
// simplificado (sem marcador) é regerado do XML antes de servir. NFC-e
// (cupom) não entra neste fluxo.
// -----------------------------------------------------------------
async function servirNfeA4Pdf(
  doc: FocusDoc,
  ref: string,
  numero: string,
  client_id: string | null,
): Promise<NextResponse> {
  const caminhoPdf = caminhoArquivo(doc, ref, 'pdf', 'pdf');
  const caminhoHtml = caminhoArquivo(doc, ref, 'pdf', 'html');

  // 1. PDF DA FOCUS ARQUIVADO = LAYOUT ORIGINAL OFICIAL → serve direto
  const pdfLocal = await lerArquivoNota(caminhoPdf);
  if (pdfLocal) {
    const { cliente } = await nomeCliente(client_id);
    return resposta(pdfLocal, 'NFe', numero, cliente);
  }

  // 2. NOTA IMPORTADA POR XML (ref = chave de acesso com 44 dígitos): nota de
  // terceiro NUNCA tem PDF na Focus — pula a coleta e vai direto pro clássico
  // gerado do XML (passo 4), sem gastar chamada na Focus.
  const importada = /^\d{44}$/.test(ref.trim());

  let coletaErro: string | null = null;
  let coletaStatus = '';
  if (!importada) {
    // 3. EMITIDA PELO APP: coleta na Focus AGORA e ARQUIVA O PDF ORIGINAL —
    // o próximo download já sai do nosso sistema no layout do modelo.
    const coleta = await coletarArquivosNota(doc, ref);
    invalidaPresenca();
    if (!coleta.ok) coletaErro = coleta.motivo || 'erro desconhecido';
    if (coleta.semArquivo) coletaStatus = coleta.status || 'processando';
    if (coleta.ok && !coleta.semArquivo) {
      const pdfColetado = await lerArquivoNota(caminhoPdf);
      if (pdfColetado) {
        const { cliente } = await nomeCliente(client_id);
        return resposta(pdfColetado, 'NFe', coleta.numero || numero, cliente);
      }
    }
  }

  // 4. FALLBACK SEM PDF NENHUM — DANFE A4 CLÁSSICO DO XML (mesmo leiaute do
  // modelo): HTML clássico arquivado serve direto; DANFE simplificado antigo
  // (sem marcador) é regerado do XML autorizado e gravado por cima
  // (idempotente). Foco da coleta falhou mas existe XML local, o clássico
  // garante que o dono NUNCA fique sem nota.
  try {
    const htmlAtual = await lerArquivoNota(caminhoHtml);
    if (htmlAtual && htmlAtual.bytes.toString('utf8').includes(MARCADOR_DANFE_A4_CLASSICO)) {
      const { cliente } = await nomeCliente(client_id);
      return resposta({ bytes: htmlAtual.bytes, contentType: htmlAtual.contentType || MIME_HTML, ext: 'html' }, 'NFe', numero, cliente);
    }
    const xmlLocal = await lerArquivoNota(caminhoArquivo(doc, ref, 'xml'));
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
    // Rede de segurança: sem XML aproveitável mas com HTML arquivado — serve o
    // que existe (nunca deixa a nota sumir; no normal este ponto não é atingido).
    if (htmlAtual) {
      const { cliente } = await nomeCliente(client_id);
      return resposta({ bytes: htmlAtual.bytes, contentType: htmlAtual.contentType || MIME_HTML, ext: 'html' }, 'NFe', numero, cliente);
    }
  } catch { /* clássico é best-effort — os erros de baixo mantêm o fluxo antigo */ }

  // 5. NADA — mesmos erros do fluxo original (pré-277)
  if (coletaErro) {
    return NextResponse.json({ ok: false, erro: `Falha ao buscar na Focus NFe: ${coletaErro}` }, { status: 502 });
  }
  if (coletaStatus) {
    return NextResponse.json({ ok: false, erro: `Nota ${coletaStatus} — sem arquivo na SEFAZ ainda.` }, { status: 409 });
  }
  return NextResponse.json({ ok: false, erro: 'Arquivo nao disponivel nem no sistema nem na Focus. Consulte a nota e tente de novo.' }, { status: 404 });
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
  // BLOCO 280 — NF-e A4 no LAYOUT ORIGINAL OFICIAL: o PDF DA FOCUS volta a
  // ser servido PRIMEIRO em toda NF-e (é o arquivo exato do modelo danfe.pdf
  // que o dono aprovou). Desfez a ordem do BLOCO 278, que colocava a
  // reprodução própria do XML na frente dele. NFC-e (modelo 65, cupom) e
  // XML seguem o fluxo original abaixo.
  // -----------------------------------------------------------------
  if (tipo === 'pdf' && doc === 'nfe') {
    return servirNfeA4Pdf(doc, ref, numero, client_id);
  }

  // 1. NOSSO sistema (NFC-e: .pdf legado e depois .html do DANFCe)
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
