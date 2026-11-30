'use client';

import React, { useState, useEffect, useCallback } from 'react';
import PortalPinGate from '@/components/doce/PortalPinGate';

/**
 * BLOCO 247 (pedido do dono): SENHA EM TODOS OS PORTAIS/TELAS DA ABA PORTAIS.
 *
 *   "todos os portais ou telas que estiverem dentro da aba portais precisa
 *    de senha par acessar"
 *
 * Os portais EXTERNOS (/notas, /financeiro, /cobrancas, /entradas,
 * /produtos-balanco, /fiscal-*) já abrem com o PIN do admin (PortalPinGate +
 * /api/notas-admin AUTH, sessão dm_notas_admin_token). A única TELA da aba
 * que abria SEM senha era o Portal do Cliente (aba interna do dashboard).
 *
 * Este wrapper fecha essa porta: checa a MESMA sessão dos portais
 * (dm_notas_admin_token) — se não houver, mostra o MESMO teclado de PIN do
 * admin (visual do 206) e valida via POST /api/notas-admin { acao: 'AUTH' }.
 * Com o PIN certo, o token é salvo na MESMA chave e a tela abre — inclusive
 * nos portais externos (uma senha única, como o dono pediu desde o 206).
 *
 * Segurança: o rate limit do AUTH é o mesmo dos portais (429 em excesso).
 */

interface Props {
  titulo: string;
  subtitulo?: string;
  icone?: string;
  accent?: string;
  children: React.ReactNode;
}

const TOKEN_KEY = 'dm_notas_admin_token';

export default function PortalSenhaGate({ titulo, subtitulo, icone, accent, children }: Props) {
  // null = ainda checando a sessão; false = pede PIN; true = liberado
  const [liberado, setLiberado] = useState<boolean | null>(null);
  const [pin, setPin] = useState('');
  const [pinErro, setPinErro] = useState('');
  const [pinBusy, setPinBusy] = useState(false);
  const [pinShake, setPinShake] = useState(false);

  useEffect(() => {
    let t: string | null = null;
    try { t = window.localStorage.getItem(TOKEN_KEY); } catch { t = null; }
    setLiberado(!!t);
  }, []);

  const onDigito = useCallback((d: string) => {
    setPin((p) => (p.length >= 6 ? p : p + d));
    setPinErro('');
  }, []);

  const onApagar = useCallback(() => setPin((p) => p.slice(0, -1)), []);

  const onEntrar = useCallback(async () => {
    if (pinBusy || pin.length === 0) return;
    setPinBusy(true);
    setPinErro('');
    try {
      const res = await fetch('/api/notas-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ acao: 'AUTH', pin }),
      });
      const d = await res.json().catch(() => null);
      if (res.ok && d?.ok && d?.token) {
        try { window.localStorage.setItem(TOKEN_KEY, String(d.token)); } catch { /* storage bloqueado */ }
        setLiberado(true);
        setPin('');
      } else {
        setPinErro(String(d?.error || 'PIN incorreto. Tente novamente.'));
        setPinShake(true);
        window.setTimeout(() => setPinShake(false), 600);
        setPin('');
      }
    } catch {
      setPinErro('Sem conexao. Tente novamente.');
    } finally {
      setPinBusy(false);
    }
  }, [pin, pinBusy]);

  if (liberado === null) {
    return (
      <div className="py-16 text-center text-gray-400">
        <i className="fa-solid fa-circle-notch fa-spin text-2xl"></i>
        <p className="text-[10px] font-bold mt-2 uppercase">Verificando acesso...</p>
      </div>
    );
  }

  if (!liberado) {
    return (
      <PortalPinGate
        titulo={titulo}
        subtitulo={subtitulo}
        icone={icone}
        accent={accent}
        pin={pin}
        pinErro={pinErro}
        pinBusy={pinBusy}
        pinShake={pinShake}
        onDigito={onDigito}
        onApagar={onApagar}
        onEntrar={onEntrar}
      />
    );
  }

  return <>{children}</>;
}
