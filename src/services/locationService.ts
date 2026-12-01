import { supabase } from '@/lib/supabaseClient';
import { authHeaders } from '@/services/userService';

/**
 * GPS: conversa com /api/location (server-side, service_role).
 * user_locations esta fechada para o anon (RLS + REVOKE) — o upsert
 * direto pelo cliente Supabase falhava com 42501 em silencio, e por
 * isso o admin nunca via a localizacao do vendedor.
 *
 * notificationService (realtime de vendas) continua usando o cliente
 * Supabase anon — sales segue legivel para o app.
 */

// Salva a ultima localizacao conhecida do usuario logado (user_id vem da sessao)
export const locationService = {
  async saveLocation(_userId: string, lat: number, lng: number): Promise<{ ok: boolean; status?: number; detail?: string }> {
    try {
      const res = await fetch('/api/location', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ latitude: lat, longitude: lng }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        console.error('[LOCATION] Erro ao salvar:', res.status, d?.error || '', d?.detail || '');
        return { ok: false, status: res.status, detail: d?.detail || d?.error || `HTTP ${res.status}` };
      }
      console.log('[LOCATION] Salva com sucesso:', lat.toFixed(5), lng.toFixed(5));
      return { ok: true };
    } catch (err: any) {
      console.error('[LOCATION] Excecao ao salvar:', err?.message);
      return { ok: false, status: 0, detail: `Rede: ${err?.message || 'sem conexao'}` };
    }
  },

  /**
   * Busca a localizacao de um usuario (ADMIN via API).
   * Retorna location=null quando o vendedor nunca enviou,
   * com status/error para o admin saber o motivo real.
   */
  async getLocation(userId: string): Promise<{
    location: { latitude: number; longitude: number; updated_at: string } | null;
    status: number | null;
    error?: string;
  }> {
    try {
      const res = await fetch(`/api/location?userId=${encodeURIComponent(userId)}`, {
        headers: authHeaders(),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        console.error('[LOCATION] Erro ao buscar:', res.status, d?.error || '');
        return { location: null, status: res.status, error: d?.error || `HTTP ${res.status}` };
      }
      const d = await res.json();
      if (!d?.location) return { location: null, status: 200 };
      return {
        location: {
          latitude: d.location.latitude,
          longitude: d.location.longitude,
          updated_at: d.location.updated_at,
        },
        status: 200,
      };
    } catch (err: any) {
      console.error('[LOCATION] Excecao ao buscar:', err?.message);
      return { location: null, status: 0, error: `Rede: ${err?.message || 'sem conexao'}` };
    }
  },

  /** Localizacao de todos os usuarios de uma vez (painel admin) */
  async getAllLocations(): Promise<Array<{ userId: string; nome: string; latitude: number; longitude: number; updatedAt: string }>> {
    try {
      const res = await fetch('/api/location?all=1', { headers: authHeaders() });
      if (!res.ok) return [];
      const d = await res.json();
      return d?.locations || [];
    } catch {
      return [];
    }
  },
};

// Tipos de notificacao disponiveis
// BLOCO 221: BAIXA_BOLETO = aviso persistido do webhook/cron (tabela notificacoes)
export type NotificationType = 'NOVA_VENDA' | 'RECEBIMENTO' | 'NOVO_CLIENTE' | 'ESTOQUE_BAIXO' | 'BAIXA_BOLETO';

export interface NotificationPref {
  type: NotificationType;
  label: string;
  icon: string;
  color: string;
  enabled: boolean;
}

export const NOTIFICATION_TYPES: NotificationPref[] = [
  { type: 'NOVA_VENDA', label: 'Venda Realizada', icon: 'fa-solid fa-cart-shopping', color: 'text-emerald-500', enabled: true },
  { type: 'RECEBIMENTO', label: 'Recebimento de Conta', icon: 'fa-solid fa-money-bill-wave', color: 'text-blue-500', enabled: true },
  { type: 'BAIXA_BOLETO', label: 'Baixa de Boleto (automática)', icon: 'fa-solid fa-bolt', color: 'text-teal-500', enabled: true },
  { type: 'NOVO_CLIENTE', label: 'Novo Cliente Cadastro', icon: 'fa-solid fa-user-plus', color: 'text-purple-500', enabled: false },
  { type: 'ESTOQUE_BAIXO', label: 'Estoque Baixo', icon: 'fa-solid fa-box-open', color: 'text-orange-500', enabled: false },
];

export interface AppNotification {
  id: string;
  type: NotificationType;
  title: string;
  body: string;
  data?: Record<string, any>;
  createdAt: string;
  read: boolean;
}

// ---------------------------------------------------------------------------
// BLOCO 255 — DELTA REAL DO RECEBIMENTO (fim do aviso fantasma de baixa).
// O `old` do realtime do Supabase (replica identity DEFAULT) NÃO traz os
// campos antigos — só o id. O código antigo fazia `Number(old.valor_pago||0)`
// = SEMPRE 0, então QUALQUER update de qualquer venda com valor pago virava
// "Recebimento de R$ X" — e como o sync consulta boletos toda rodada, o dono
// via a MESMA baixa (ex.: R$ 487.55 do Posto Serra Geral) toda vez que abria
// o app. Agora o delta vem de um CACHE LOCAL do último valor_pago conhecido:
//   - primeira vista de cada venda (ex.: ao abrir o app) só alimenta o cache
//     — NADA de aviso;
//   - aviso só quando o valor pago AUMENTA de verdade (baixa real), com o
//     VALOR QUE ENTROU (o delta) no corpo — o que o dono pediu pra ver.
// ---------------------------------------------------------------------------
const PAID_CACHE_KEY = 'admin_paid_cache';
const PAID_CACHE_MAX = 400;

function lerCachePagos(): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    return JSON.parse(localStorage.getItem(PAID_CACHE_KEY) || '{}') as Record<string, number>;
  } catch { return {}; }
}

function salvarCachePagos(cache: Record<string, number>) {
  if (typeof window === 'undefined') return;
  try {
    const chaves = Object.keys(cache);
    if (chaves.length > PAID_CACHE_MAX) {
      for (const k of chaves.slice(0, chaves.length - PAID_CACHE_MAX)) delete cache[k];
    }
    localStorage.setItem(PAID_CACHE_KEY, JSON.stringify(cache));
  } catch { /* storage bloqueado não pode quebrar o aviso */ }
}

// Servico de notificacoes realtime via Supabase
export const notificationService = {
  subscribeToRealtime(callback: (notification: AppNotification) => void, enabledTypes: NotificationType[]) {
    const channel = supabase
      .channel('admin-notifications')
      .on('postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'sales' },
        (payload: any) => {
          const s = payload.new;
          if (!s) return;
          if (enabledTypes.includes('NOVA_VENDA')) {
            console.log('[NOTIF] Nova venda detectada via realtime:', s.id);
            const valor = Number(s.valor_total || 0).toFixed(2);
            const metodo = s.metodo_pagamento === 'A_PRAZO' ? 'A Prazo' : (s.metodo_pagamento || '');
            const vendedor = s.vendedor_id ? s.vendedor_id.substring(0, 8) : '?';
            callback({
              id: s.id,
              type: 'NOVA_VENDA',
              title: 'Nova Venda!',
              body: `R$ ${valor} - ${metodo}`,
              data: { saleId: s.id, vendedorId: s.vendedor_id, clientId: s.client_id },
              createdAt: s.data_venda || new Date().toISOString(),
              read: false,
            });
          }
        }
      )
      .on('postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'sales' },
        (payload: any) => {
          const s = payload.new;
          if (!s) return;
          // BLOCO 255: `old` do realtime não traz valor_pago (só o id) — o
          // delta real vem do cache local (ler os helpers acima). Sem delta
          // confirmado = espelho/rotina do sync = NÃO avisa.
          const chave = String(s.id);
          const cache = lerCachePagos();
          const pagoAntes = cache[chave];
          const novoPago = Number(s.valor_pago || 0);
          cache[chave] = novoPago;
          salvarCachePagos(cache);
          if (pagoAntes !== undefined && novoPago > pagoAntes && enabledTypes.includes('RECEBIMENTO')) {
            const received = Math.round((novoPago - pagoAntes) * 100) / 100;
            const total = Number(s.valor_total || 0);
            const isFull = String(s.status_pagamento).toUpperCase() === 'PAGO' || (total > 0 && novoPago >= total);
            console.log('[NOTIF] Recebimento real detectado via realtime:', s.id, 'R$', received);
            callback({
              id: s.id + '-recv-' + Date.now(),
              type: 'RECEBIMENTO',
              title: isFull ? 'Conta Recebida!' : 'Recebimento Parcial',
              body: `R$ ${received.toFixed(2)} recebido${isFull ? ' (pagou tudo)' : ''}`,
              data: { saleId: s.id, vendedorId: s.vendedor_id, clientId: s.client_id },
              createdAt: new Date().toISOString(),
              read: false,
            });
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  },

  getPreferences(): NotificationType[] {
    if (typeof window === 'undefined') return NOTIFICATION_TYPES.filter(n => n.enabled).map(n => n.type);
    try {
      const saved = localStorage.getItem('admin_notif_prefs');
      if (saved) return JSON.parse(saved);
    } catch (e) {}
    return NOTIFICATION_TYPES.filter(n => n.enabled).map(n => n.type);
  },

  savePreferences(types: NotificationType[]) {
    if (typeof window === 'undefined') return;
    // BLOCO 118.4 (HOTFIX iPHONE): storage bloqueado nao pode quebrar a tela.
    try {
      localStorage.setItem('admin_notif_prefs', JSON.stringify(types));
    } catch { /* ignora */ }
  },
};
