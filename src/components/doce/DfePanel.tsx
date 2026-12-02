'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { authHeaders } from '@/services/userService';

/**
 * BLOCO 261 — PAINEL SEFAZ DFe DIRETO (CAMINHO B) — aba XML → Produtos.
 *
 * O dono pediu: "vamos ao caminho B para automatizar a entrada de notas...
 * app deve informar que chegou nova nota... deixe pronto".
 *
 * Este painel cuida de:
 *   - CONFIGURAÇÃO: CNPJ + certificado A1 (.pfx) + senha + ambiente, gravados
 *     de forma segura no banco (nunca voltam para a tela — só o estado);
 *   - TESTE REAL na SEFAZ (consNSU) com mensagem em português claro;
 *   - BUSCAR AGORA (forçada) e busca automática ao abrir a aba (com throttle
 *     de 4 min no servidor — abrir a aba não queima a SEFAZ);
 *   - quando chegam notas novas: toast + recarrega a fila (notificação
 *     persistida chega pelo sino do app, feita no servidor).
 *
 * O fluxo de vincular produtos continua EXATAMENTE o que já existe (fila do
 * Bloco 95) — a diferença é que agora as notas chegam sozinhas da SEFAZ.
 */

interface EstadoDfe {
  configurado: boolean;
  cnpj: string;
  tpAmb: number;
  cufAutor: string;
  ultNsu: number;
  ultimaSincro: string | null;
  ativo: boolean;
  certSubject: string | null;
  certValidade: string | null;
  temCert: boolean;
}

interface ResumoSync {
  ok: boolean;
  motivo?: string;
  mensagem?: string;
  erro?: string;
  novasNotas?: number;
  itens?: number;
  autoVinculados?: number;
  pendentesXml?: number;
}

const fmtData = (iso: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('pt-BR');
};

interface DfePanelProps {
  showToast: (message: string, type?: 'success' | 'error') => void;
  /** Recarrega a fila de importações do pai quando notas novas chegam. */
  onImportadas?: () => void;
}

const DfePanel: React.FC<DfePanelProps> = ({ showToast, onImportadas }) => {
  const [config, setConfig] = useState<EstadoDfe | null>(null);
  const [sqlPendente, setSqlPendente] = useState<string | null>(null);
  const [aberto, setAberto] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [testando, setTestando] = useState(false);
  const [buscando, setBuscando] = useState(false);
  const [ultimaBusca, setUltimaBusca] = useState<string | null>(null);
  const autoFeitoRef = useRef(false);

  // form
  const [fCnpj, setFCnpj] = useState('');
  const [fSenha, setFSenha] = useState('');
  const [fPfx, setFPfx] = useState<string>('');
  const [fPfxNome, setFPfxNome] = useState<string>('');
  const [fTpAmb, setFTpAmb] = useState(1);
  const [fUf, setFUf] = useState('43');

  const carregarStatus = useCallback(async () => {
    try {
      const r = await fetch('/api/dfe-config', { headers: authHeaders() });
      const j = await r.json();
      if (r.status === 503) { setSqlPendente(String(j?.erro || '')); return; }
      if (j?.ok && j?.config) {
        setConfig(j.config as EstadoDfe);
        setFCnpj(j.config.cnpj || '');
        setFTpAmb(j.config.tpAmb || 1);
        setFUf(j.config.cufAutor || '43');
      }
    } catch {
      /* silencioso — painel é melhor-esforço */
    }
  }, []);

  const rodarSync = useCallback(async (force: boolean) => {
    try {
      const r = await fetch('/api/dfe-sync', {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      const j: ResumoSync = await r.json();
      if (r.status === 503) { setSqlPendente(String(j?.erro || '')); return; }
      if (j?.ok) {
        setUltimaBusca(new Date().toLocaleTimeString('pt-BR'));
        if ((j.novasNotas || 0) > 0) {
          showToast(
            `${j.novasNotas} nota(s) de entrada chegaram da SEFAZ — ${j.autoVinculados} item(ns) já vinculado(s) automaticamente. Confira na fila.`,
            'success',
          );
          onImportadas?.();
        }
      } else if (j?.motivo !== 'NAO_CONFIGURADO' && j?.motivo !== 'MUITO_RECENTE') {
        showToast(`SEFAZ: ${j?.mensagem || 'falha na busca'}`, 'error');
      }
    } catch {
      /* silencioso */
    }
  }, [showToast, onImportadas]);

  useEffect(() => { carregarStatus(); }, [carregarStatus]);

  // busca automática silenciosa ao abrir a aba (servidor tem throttle de 4 min)
  useEffect(() => {
    if (autoFeitoRef.current) return;
    if (config?.configurado && config?.ativo) {
      autoFeitoRef.current = true;
      rodarSync(false);
    }
  }, [config, rodarSync]);

  const salvar = async () => {
    if (!fCnpj.replace(/\D/g, '').match(/^.{14}$/)) {
      showToast('CNPJ deve ter 14 dígitos.', 'error');
      return;
    }
    if (!config?.temCert && !fPfx) {
      showToast('Escolha o arquivo do certificado (.pfx).', 'error');
      return;
    }
    if (!config?.temCert && !fSenha) {
      showToast('Digite a senha do certificado.', 'error');
      return;
    }
    setSalvando(true);
    try {
      const r = await fetch('/api/dfe-config', {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          acao: 'SALVAR',
          cnpj: fCnpj,
          ...(fPfx ? { pfxBase64: fPfx } : {}),
          ...(fSenha ? { senha: fSenha } : {}),
          tpAmb: fTpAmb,
          cufAutor: fUf,
        }),
      });
      const j = await r.json();
      if (j?.ok) {
        showToast(j.mensagem || 'Certificado configurado.', 'success');
        setAberto(false);
        setFPfx('');
        setFSenha('');
        setFPfxNome('');
        await carregarStatus();
        await rodarSync(true);
      } else {
        showToast(j?.erro || 'Falha salvando a config.', 'error');
      }
    } catch (e) {
      showToast(`Falha salvando: ${(e as Error).message}`, 'error');
    } finally {
      setSalvando(false);
    }
  };

  const testar = async () => {
    setTestando(true);
    try {
      const r = await fetch('/api/dfe-config', {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ acao: 'TESTAR' }),
      });
      const j = await r.json();
      showToast(j?.mensagem || (j?.ok ? 'SEFAZ OK.' : 'SEFAZ recusou — veja a mensagem.'), j?.ok ? 'success' : 'error');
    } catch (e) {
      showToast(`Falha testando: ${(e as Error).message}`, 'error');
    } finally {
      setTestando(false);
    }
  };

  const buscarAgora = async () => {
    setBuscando(true);
    try {
      await rodarSync(true);
    } finally {
      setBuscando(false);
      await carregarStatus();
    }
  };

  const escolherPfx = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFPfxNome(file.name);
    const buf = await file.arrayBuffer();
    let bin = '';
    const bytes = new Uint8Array(buf);
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    setFPfx(btoa(bin));
  };

  if (sqlPendente) {
    return (
      <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4">
        <div className="flex items-start gap-2">
          <i className="fa-solid fa-triangle-exclamation text-amber-600 mt-0.5" />
          <div className="min-w-0">
            <div className="font-bold text-sm text-amber-900">Entrada automática (SEFAZ) precisa de 1 SQL</div>
            <p className="text-xs text-amber-800 mt-1">{sqlPendente}</p>
            <a href="/bloco261-dfe-notas-entrada.sql" target="_blank" rel="noreferrer" className="text-xs font-bold text-amber-900 underline mt-1 inline-block">
              Abrir o SQL pronto (/bloco261-dfe-notas-entrada.sql)
            </a>
          </div>
        </div>
      </div>
    );
  }

  const diasCert = config?.certValidade
    ? Math.floor((new Date(config.certValidade).getTime() - Date.now()) / 86400000)
    : null;

  return (
    <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-4 space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <i className="fa-solid fa-building-columns text-teal-600" />
          <span className="font-bold text-sm text-gray-900">Entrada automática — SEFAZ (certificado A1)</span>
          {config?.configurado && (
            <span className="text-[10px] font-bold bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded-full flex-shrink-0">ATIVO</span>
          )}
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          {config?.configurado ? (
            <>
              <button
                onClick={buscarAgora}
                disabled={buscando}
                className="px-3 h-8 rounded-xl text-xs font-bold bg-teal-600 text-white hover:bg-teal-700 disabled:opacity-50 flex items-center gap-1.5"
              >
                {buscando ? <i className="fa-solid fa-spinner fa-spin" /> : <i className="fa-solid fa-download" />}
                BUSCAR AGORA
              </button>
              <button
                onClick={testar}
                disabled={testando}
                className="px-3 h-8 rounded-xl text-xs font-bold border border-gray-200 text-gray-700 hover:bg-gray-50 disabled:opacity-50 flex items-center gap-1.5"
              >
                {testando ? <i className="fa-solid fa-spinner fa-spin" /> : <i className="fa-solid fa-plug-circle-check" />}
                TESTAR
              </button>
              <button
                onClick={() => setAberto((v) => !v)}
                className="px-3 h-8 rounded-xl text-xs font-bold border border-gray-200 text-gray-700 hover:bg-gray-50"
              >
                RECONFIGURAR
              </button>
            </>
          ) : (
            <button
              onClick={() => setAberto((v) => !v)}
              className="px-3 h-8 rounded-xl text-xs font-bold bg-teal-600 text-white hover:bg-teal-700 flex items-center gap-1.5"
            >
              <i className="fa-solid fa-certificate" />
              CONFIGURAR CERTIFICADO A1
            </button>
          )}
        </div>
      </div>

      <p className="text-xs text-gray-500 leading-relaxed">
        O app consulta a SEFAZ sozinho (todo dia e quando você abre esta aba) e traz TODA nota emitida contra o seu
        CNPJ — suas compras nos distribuidores. Os itens entram na fila abaixo: quem tem EAN ou código já vinculado
        conecta sozinho, o resto você vincula com 1 toque. Sem validade, sem papel.
      </p>

      {config?.configurado && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div className="bg-gray-50 rounded-xl px-3 py-2">
            <div className="text-[10px] font-bold text-gray-500 uppercase">CNPJ</div>
            <div className="text-xs font-bold text-gray-900 truncate">{config.cnpj}</div>
          </div>
          <div className="bg-gray-50 rounded-xl px-3 py-2">
            <div className="text-[10px] font-bold text-gray-500 uppercase">Ambiente</div>
            <div className="text-xs font-bold text-gray-900">{config.tpAmb === 2 ? 'HOMOLOGAÇÃO' : 'PRODUÇÃO'}</div>
          </div>
          <div className="bg-gray-50 rounded-xl px-3 py-2">
            <div className="text-[10px] font-bold text-gray-500 uppercase">Última busca</div>
            <div className="text-xs font-bold text-gray-900">{ultimaBusca || fmtData(config.ultimaSincro)}</div>
          </div>
          <div className={`rounded-xl px-3 py-2 ${diasCert !== null && diasCert < 30 ? 'bg-rose-50' : 'bg-gray-50'}`}>
            <div className="text-[10px] font-bold text-gray-500 uppercase">Certificado vence</div>
            <div className={`text-xs font-bold ${diasCert !== null && diasCert < 30 ? 'text-rose-700' : 'text-gray-900'}`}>
              {diasCert !== null ? `${diasCert} dias` : '—'}
            </div>
          </div>
        </div>
      )}

      {aberto && (
        <div className="border border-gray-100 rounded-2xl p-4 space-y-3 bg-gray-50/60">
          <div className="font-bold text-sm text-gray-900">Certificado A1 da empresa</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block">
              <span className="text-[11px] font-bold text-gray-500 uppercase">CNPJ (destinatário)</span>
              <input
                value={fCnpj}
                onChange={(e) => setFCnpj(e.target.value)}
                placeholder="00.000.000/0000-00"
                className="mt-1 w-full h-10 px-3 rounded-xl border border-gray-200 text-sm font-bold text-gray-900 focus:outline-none focus:ring-2 focus:ring-teal-500"
              />
            </label>
            <label className="block">
              <span className="text-[11px] font-bold text-gray-500 uppercase">
                Arquivo .pfx {config?.temCert ? '(novo — opcional)' : ''}
              </span>
              <input
                type="file"
                accept=".pfx,.p12"
                onChange={escolherPfx}
                className="mt-1 w-full text-xs text-gray-700 file:h-10 file:px-3 file:rounded-xl file:border-0 file:bg-teal-50 file:text-teal-700 file:font-bold file:cursor-pointer"
              />
              {fPfxNome && <span className="text-[11px] text-gray-500">{fPfxNome}</span>}
            </label>
            <label className="block">
              <span className="text-[11px] font-bold text-gray-500 uppercase">
                Senha do certificado {config?.temCert ? '(novo — opcional)' : ''}
              </span>
              <input
                type="password"
                value={fSenha}
                onChange={(e) => setFSenha(e.target.value)}
                placeholder="••••••"
                className="mt-1 w-full h-10 px-3 rounded-xl border border-gray-200 text-sm font-bold text-gray-900 focus:outline-none focus:ring-2 focus:ring-teal-500"
              />
            </label>
            <label className="block">
              <span className="text-[11px] font-bold text-gray-500 uppercase">Ambiente</span>
              <select
                value={fTpAmb}
                onChange={(e) => setFTpAmb(Number(e.target.value))}
                className="mt-1 w-full h-10 px-3 rounded-xl border border-gray-200 text-sm font-bold text-gray-900 bg-white focus:outline-none focus:ring-2 focus:ring-teal-500"
              >
                <option value={1}>PRODUÇÃO (notas reais)</option>
                <option value={2}>HOMOLOGAÇÃO (teste)</option>
              </select>
            </label>
            <label className="block">
              <span className="text-[11px] font-bold text-gray-500 uppercase">UF do autor da consulta</span>
              <select
                value={fUf}
                onChange={(e) => setFUf(e.target.value)}
                className="mt-1 w-full h-10 px-3 rounded-xl border border-gray-200 text-sm font-bold text-gray-900 bg-white focus:outline-none focus:ring-2 focus:ring-teal-500"
              >
                <option value="43">RS</option>
                <option value="35">SP</option>
                <option value="41">PR</option>
                <option value="42">SC</option>
                <option value="31">MG</option>
                <option value="33">RJ</option>
                <option value="29">BA</option>
                <option value="26">PE</option>
                <option value="23">CE</option>
                <option value="52">GO</option>
                <option value="21">MA</option>
                <option value="15">PA</option>
              </select>
            </label>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={salvar}
              disabled={salvando}
              className="px-4 h-10 rounded-xl text-xs font-bold bg-teal-600 text-white hover:bg-teal-700 disabled:opacity-50 flex items-center gap-2"
            >
              {salvando ? <i className="fa-solid fa-spinner fa-spin" /> : <i className="fa-solid fa-floppy-disk" />}
              SALVAR
            </button>
            <span className="text-[11px] text-gray-500">A senha fica guardada só no servidor — nunca volta para a tela.</span>
          </div>
        </div>
      )}
    </div>
  );
};

export default DfePanel;
