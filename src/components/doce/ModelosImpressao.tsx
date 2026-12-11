'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import { DanfeFiscalData, danfeFiscal80 } from '@/lib/danfe80';
import { danfeFiscal80Html } from '@/lib/danfe80Html';
import { danfe110Html } from '@/lib/danfe110Html';
import { DEMO_DANFE_69 } from '@/lib/danfeDemo';
import { miniBoleto80Html, type MiniBoletoDados } from '@/lib/miniBoleto80Html';
import { miniBoleto110Html } from '@/lib/miniBoleto110Html';
import { comprovanteBoletoTexto } from '@/lib/danfeTexto';
import { lerLarguraPapel, salvarLarguraPapel, type LarguraPapel, dotsDaLargura } from '@/lib/impressao110';
import { imprimirHtmlViaBt } from '@/lib/impressaoHtml';
import { imprimirHtmlViaUsb, lerCanalImpressao, dispositivoIOS } from '@/lib/usbPrint';

/**
 * MODELOS DE IMPRESSAO — VISUALIZACAO + IMPRESSAO dos documentos termicos.
 *
 * BLOCO 158 (dono: "PEGAR A DANFE CRIADA NA NFE E CRIAR ALGO 100% A ESSE
 * LAYOUT AQUI... SEMPRE OTIMIZADO PARA IMPRESSAO EM 80MM, DEIXE A MELHOR
 * DEFINICAO DE QUALIDADE DA FONTE"): o preview mostra o LAYOUT DE REFERENCIA
 * do dono (grade, caixa de valor total em destaque, codigo de barras CODE 128
 * e fonte monoespacada de melhor definicao) — exatamente a folha que sai no
 * canal USB.
 *
 * BLOCO 185/186: o Bluetooth tambem imprime ESTA MESMA FOLHA (raster 203dpi
 * do HTML — btRaster) e nao mais o texto 48 colunas. Nos dois canais o papel
 * sai identico.
 *
 * BLOCO 282 (dono: "hoje ja temos impressao de cupom e nfe(mini danfe) e nfc
 * e tbm o mini boleto em 80mm! preciso que crie o layout para imprimir tbm em
 * 110mm! no caso do boleto use modo paisagem!"): este hub agora mostra os
 * DOIS tamanhos de rolo:
 *   - Largura: 80mm | 110mm — chip que grava a CONFIGURACAO GLOBAL do
 *     aparelho (localStorage docemania_largura_papel via impressao110.ts).
 *     TODOS os impressos do sistema obedecem: cupom (66 colunas), MINI DANFE
 *     110mm (danfe110Html) e MINI BOLETO 110mm PAISAGEM (miniBoleto110Html —
 *     o boleto sai DEITADO no rolo, como o boleto real).
 *   - Documento: MINI DANFE (cupom fiscal real quando aberto de uma venda;
 *     demonstracao NF-e 69 quando aberto das Configuracoes) | MINI BOLETO
 *     (demonstracao com linha digitavel, codigo de barras e PIX).
 *
 * Canais: Bluetooth (Web Bluetooth) e USB do PC (papel virtual do navegador).
 * O canal padrao do dispositivo e o mesmo do cupom.
 */

interface ModelosImpressaoProps {
  abrir: boolean;
  onClose: () => void;
  /** Dados reais do cupom fiscal (quando veem do portal/venda); demo quando ausente */
  cupom?: DanfeFiscalData | null;
  showToast?: (msg: string, tipo?: 'success' | 'error') => void;
}

// ---------------------------------------------------------------------------
// Dados DEMO — NF-e 69 Serie 1 do MODELO DE REFERENCIA do dono
// (Mini DANFE 80mm - NF-e 69 Serie 1.html) — vivem em src/lib/danfeDemo.ts
// ---------------------------------------------------------------------------
const DEMO_CUPOM: DanfeFiscalData = DEMO_DANFE_69;

// BLOCO 282: boleto de DEMONSTRACAO (mesma base do QA do btRaster) — linha
// digitavel, codigo de barras (44 digitos do Inter) e PIX copia-e-cola.
const DEMO_BOLETO: MiniBoletoDados = {
  beneficiarioNome: 'DOCE MANIA',
  pagadorNome: 'CLIENTE EXEMPLO LTDA',
  pagadorDoc: '12345678900',
  valor: 123.45,
  vencimento: '2026-12-05',
  status: 'A_RECEBER',
  linhaDigitavel: '07790000016443.80000000 03147.415000 1 45570000012345',
  codigoBarras: '07790000000164438000000003147415000145000000000001',
  pixCopiaECola: '00020126580014BR.GOV.BCB.PIX0136a1b2c3d4-e5f6-7890-abcd-ef12345678905204000053039865405123.455802BR5913DOCE MANIA6009SAO PAULO62070503***6304ABCD',
  vendaRef: 'DEMO-281',
  seuNumero: 'DMDEMO1',
};

type DocDemo = 'DANFE' | 'BOLETO';

const ModelosImpressao: React.FC<ModelosImpressaoProps> = ({ abrir, onClose, cupom, showToast }) => {
  const [ocupado, setOcupado] = useState<'bt' | 'usb' | ''>('');
  // canal atual / iOS / largura so existem no navegador — estado pos-montagem
  // evita mismatch de hidratacao (lerCanalImpressao/lerLarguraPapel leem localStorage)
  const [montado, setMontado] = useState(false);
  const [canalAtual, setCanalAtual] = useState<'BT' | 'USB'>('BT');
  const [ios, setIos] = useState(false);
  // BLOCO 282: largura do papel (config global do aparelho) + documento em exibicao
  const [largura, setLargura] = useState<LarguraPapel>('80MM');
  const [doc, setDoc] = useState<DocDemo>('DANFE');
  useEffect(() => {
    if (!abrir) return;
    setMontado(true);
    setCanalAtual(lerCanalImpressao());
    setIos(dispositivoIOS());
    setLargura(lerLarguraPapel());
  }, [abrir]);

  /** Troca a largura do papel — grava a CONFIG GLOBAL (vale para todos os impressos). */
  const trocarLargura = (l: LarguraPapel) => {
    setLargura(l);
    salvarLarguraPapel(l);
    showToast?.(l === '110MM' ? 'Papel 110mm — todos os impressos deste aparelho saem em 110mm' : 'Papel 80mm — todos os impressos deste aparelho saem em 80mm', 'success');
  };

  const cupomFinal = cupom || DEMO_CUPOM;
  const ehDemo = !cupom;
  const boletoDados: MiniBoletoDados = useMemo(() => ({ ...DEMO_BOLETO }), []);

  // BLOCO 282: HTML do papel em exibicao (async — QR da NFC-e / do PIX).
  // Regenera quando mudar o documento OU a largura do papel.
  const [htmlDoc, setHtmlDoc] = useState('');
  useEffect(() => {
    if (!abrir) { setHtmlDoc(''); return; }
    let vivo = true;
    const gerar = doc === 'DANFE'
      ? (largura === '110MM' ? danfe110Html(cupomFinal) : danfeFiscal80Html(cupomFinal))
      : (largura === '110MM' ? miniBoleto110Html(boletoDados) : miniBoleto80Html(boletoDados));
    gerar.then((h) => { if (vivo) setHtmlDoc(h); }).catch(() => { if (vivo) setHtmlDoc(''); });
    return () => { vivo = false; };
  }, [abrir, doc, largura, cupomFinal, boletoDados]);

  // texto 48 colunas — fallback do canal Bluetooth (se o navegador nao rasterizar)
  const textoDanfe = useMemo(() => {
    try { return danfeFiscal80(cupomFinal); } catch { return ''; }
  }, [cupomFinal]);

  // BLOCO 170 (mesma tecnica do mini boleto): preview com ZOOM REAL — o
  // transform:scale do @media screen nao muda o layout e o iframe cortava o
  // papel. Aqui: transform none + zoom que cabe na largura do iframe.
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const recalcularPreview = () => {
    const frame = frameRef.current;
    if (!frame) return;
    try {
      const docIframe = frame.contentDocument;
      if (!docIframe || !docIframe.body) return;
      // papel logico do gerador: 70mm (80mm) | 103/104mm (110mm) @ 96dpi
      const larguraPapel = largura === '110MM' ? 393.1 : 264.6;
      const disp = frame.clientWidth || 430;
      const zoom = Math.min(1.6, Math.max(1, Math.floor((disp / larguraPapel) * 100) / 100));
      docIframe.body.style.transform = 'none';
      docIframe.body.style.zoom = String(zoom);
      requestAnimationFrame(() => {
        try { frame.style.height = `${Math.ceil(docIframe.documentElement.scrollHeight)}px`; } catch { /* ignora */ }
      });
    } catch { /* cross-origin impossivel com srcdoc — ignora */ }
  };
  useEffect(() => {
    if (!abrir || !htmlDoc) return;
    const onResize = () => recalcularPreview();
    window.addEventListener('resize', onResize);
    const t1 = setTimeout(recalcularPreview, 200);
    const t2 = setTimeout(recalcularPreview, 600);
    return () => {
      window.removeEventListener('resize', onResize);
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [abrir, htmlDoc, largura, doc]);

  if (!abrir) return null;

  // ---------- impressao do documento em exibicao (USB = HTML / BT = raster) ----------
  const imprimirDoc = async (canal: 'bt' | 'usb') => {
    setOcupado(canal);
    try {
      const ehBoleto = doc === 'BOLETO';
      const e110 = largura === '110MM';
      const dots = dotsDaLargura(largura);
      const gerarTela = () => {
        if (ehBoleto) return e110 ? miniBoleto110Html(boletoDados) : miniBoleto80Html(boletoDados);
        return e110 ? danfe110Html(cupomFinal) : danfeFiscal80Html(cupomFinal);
      };
      const gerarRaster = () => {
        if (ehBoleto) return e110 ? miniBoleto110Html(boletoDados, { raster: true }) : miniBoleto80Html(boletoDados, { raster: true });
        return e110 ? danfe110Html(cupomFinal, { raster: true }) : danfeFiscal80Html(cupomFinal, { raster: true });
      };
      const rotulo = `${ehBoleto ? 'Mini Boleto' : 'Mini DANFE'} ${e110 ? '110mm' : '80mm'}`;

      if (canal === 'usb' || lerCanalImpressao() === 'USB') {
        if (!htmlDoc) { showToast?.('Documento indisponível para o layout.', 'error'); return; }
        imprimirHtmlViaUsb(htmlDoc, (m) => showToast?.(`Falha na janela USB: ${m}`, 'error'));
        showToast?.('Janela de impressão aberta — escolha a térmica USB.', 'success');
        return;
      }
      // BT: rasteriza o MESMO papel (larguraDots conforme o rolo).
      // Fallback do raster: BOLETO = texto do comprovante de boleto;
      // DANFE = texto 48 colunas do cupom fiscal.
      const ok = await imprimirHtmlViaBt(
        gerarRaster,
        () => (ehBoleto ? comprovanteBoletoTexto(boletoDados) : textoDanfe),
        { larguraDots: dots },
      );
      if (ok) showToast?.(`${rotulo} enviado à impressora Bluetooth!`, 'success');
      else showToast?.('Impressão não realizada — conecte a impressora.', 'error');
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      showToast?.(msg === 'BLUETOOTH_NAO_SUPORTADO'
        ? 'Bluetooth indisponível aqui — use o canal USB do PC.'
        : `Erro: ${msg}`, 'error');
    } finally {
      setOcupado('');
    }
  };

  const canalAtualSel = canalAtual;
  const iosSel = montado && ios;
  const rotuloDoc = doc === 'BOLETO' ? 'Mini Boleto' : 'Mini DANFE';
  const dicaPaisagem = doc === 'BOLETO' && largura === '110MM';

  return (
    <div className="fixed inset-0 z-[170] bg-black/80 backdrop-blur-sm flex flex-col" role="dialog" aria-label="Modelos de impressão">
      {/* HEADER */}
      <div className="bg-slate-900 text-white px-4 py-3 flex items-center gap-3 shrink-0">
        <button onClick={onClose} className="w-9 h-9 rounded-full bg-white/15 flex items-center justify-center active:scale-90" aria-label="Fechar">
          <i className="fa-solid fa-xmark"></i>
        </button>
        <div className="flex-1 min-w-0">
          <p className="text-[10px] font-black uppercase tracking-widest">Modelos de impressão</p>
          <p className="text-[9px] font-bold text-white/60 truncate">Papel térmico {largura === '110MM' ? '110mm' : '80mm'} — como sai na térmica</p>
        </div>
        {doc === 'DANFE' && ehDemo && (
          <span className="text-[8px] font-black uppercase bg-amber-400 text-amber-950 px-2 py-1 rounded-md shrink-0">Exemplo NF-e 69</span>
        )}
        {doc === 'BOLETO' && (
          <span className="text-[8px] font-black uppercase bg-amber-400 text-amber-950 px-2 py-1 rounded-md shrink-0">Demonstração</span>
        )}
      </div>

      {/* BLOCO 282 — SELETORES: documento + largura do papel (config global) */}
      <div className="bg-slate-900/95 border-t border-white/10 px-4 py-2.5 space-y-2 shrink-0">
        <div className="flex gap-2">
          <div className="flex bg-white/10 p-1 rounded-xl flex-1">
            <button onClick={() => setDoc('DANFE')} className={`flex-1 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-wide transition-all ${doc === 'DANFE' ? 'bg-white text-slate-900 shadow' : 'text-white/60'}`}>
              <i className="fa-solid fa-file-invoice mr-1"></i>Mini DANFE
            </button>
            <button onClick={() => setDoc('BOLETO')} className={`flex-1 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-wide transition-all ${doc === 'BOLETO' ? 'bg-white text-slate-900 shadow' : 'text-white/60'}`}>
              <i className="fa-solid fa-barcode mr-1"></i>Mini Boleto
            </button>
          </div>
          <div className="flex bg-white/10 p-1 rounded-xl flex-1">
            <button onClick={() => trocarLargura('80MM')} className={`flex-1 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-wide transition-all ${largura === '80MM' ? 'bg-white text-slate-900 shadow' : 'text-white/60'}`}>
              80mm
            </button>
            <button onClick={() => trocarLargura('110MM')} className={`flex-1 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-wide transition-all ${largura === '110MM' ? 'bg-white text-slate-900 shadow' : 'text-white/60'}`}>
              110mm
            </button>
          </div>
        </div>
        <p className="text-[8px] font-bold text-white/40 text-center leading-snug">
          {largura === '110MM'
            ? <>Papel <b className="text-white/70">110mm</b> gravado neste aparelho — cupom, DANFE e mini boleto do sistema inteiro saem em 110mm{dicaPaisagem ? ' (o boleto sai DEITADO — paisagem)' : ''}.</>
            : <>Papel <b className="text-white/70">80mm</b> gravado neste aparelho — toque em 110mm para trocar o rolo de todos os impressos.</>}
        </p>
      </div>

      {/* CONTEUDO — PREVIEW do papel real (HTML isolado no iframe) */}
      <div className="flex-1 overflow-y-auto bg-slate-950/60 p-4">
        <div className="space-y-3">
          <p className="text-[9px] font-black text-white/50 uppercase tracking-wide text-center">
            Papel térmico {largura === '110MM' ? '110mm' : '80mm'}{dicaPaisagem ? ' — paisagem (boleto deitado)' : ''} — como sai da impressora
          </p>
          {htmlDoc ? (
            <iframe
              srcDoc={htmlDoc}
              title={`${rotuloDoc} ${largura === '110MM' ? '110mm' : '80mm'}`}
              ref={frameRef}
              onLoad={recalcularPreview}
              className="w-[430px] max-w-full mx-auto block bg-white rounded shadow-lg border-0"
              style={{ minHeight: '320px' }}
            />
          ) : (
            <p className="text-center text-[10px] font-bold text-white/60 py-10">Gerando o papel...</p>
          )}
          {dicaPaisagem && (
            <p className="text-[8px] font-bold text-amber-200/80 bg-amber-500/10 border border-amber-400/30 rounded-xl px-3 py-2 text-center leading-snug">
              <i className="fa-solid fa-rotate-left mr-1"></i>PAISAGEM: o boleto sai GIRADO no rolo (como o boleto real) — rasgue e gire a folha 90° no sentido ANTI-HORÁRIO para ler.
            </p>
          )}
          {!iosSel && (
            <p className="text-[8px] font-bold text-white/40 text-center leading-snug">
              USB e Bluetooth: sai EXATAMENTE esta folha (o BT rasteriza este mesmo papel a 203dpi; se o navegador não rasterizar, sai o texto de 48 colunas).
            </p>
          )}
        </div>
      </div>

      {/* RODAPE — ACOES DE IMPRESSAO */}
      <div className="shrink-0 border-t border-white/10 bg-slate-900 px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
        {!iosSel && (
          <p className="text-[8px] font-black text-white/40 uppercase tracking-wide mb-2 text-center">
            Canal atual: {canalAtualSel === 'USB' ? 'USB do PC' : 'Bluetooth'} · Papel: {largura === '110MM' ? '110mm' : '80mm'}
          </p>
        )}
        <div className="flex gap-2 max-w-[520px] mx-auto">
          {!iosSel && (
            <button onClick={() => void imprimirDoc('bt')} disabled={ocupado !== ''} className="flex-1 bg-indigo-600 text-white font-black py-3.5 rounded-2xl text-[10px] uppercase tracking-widest active:scale-95 disabled:opacity-60 flex items-center justify-center gap-2">
              <i className={`fa-solid ${ocupado === 'bt' ? 'fa-spinner fa-spin' : 'fa-bluetooth-b'}`}></i> Bluetooth
            </button>
          )}
          <button onClick={() => void imprimirDoc('usb')} disabled={ocupado !== ''} className="flex-1 bg-emerald-600 text-white font-black py-3.5 rounded-2xl text-[10px] uppercase tracking-widest active:scale-95 disabled:opacity-60 flex items-center justify-center gap-2">
            <i className={`fa-solid ${ocupado === 'usb' ? 'fa-spinner fa-spin' : 'fa-print'}`}></i> USB do PC
          </button>
        </div>
      </div>
    </div>
  );
};

export default ModelosImpressao;
