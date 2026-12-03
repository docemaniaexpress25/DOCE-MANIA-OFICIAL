// RELATÓRIO DE FATURAMENTO POR CLIENTE (média - 40%) agrupado por bairro
// Busca clients + sales do Supabase com paginação e calcula:
//   media = soma(valor_total) / qtde_vendas
//   liquida = media * 0.60 (subtrai 40%)
const SUPABASE_URL = 'https://eyjhqjrczzpfthsddlpg.supabase.co/rest/v1';
const KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImV5amhxanJjenpwZnRoc2RkbHBnIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Njk0MjczNTYsImV4cCI6MjA4NTAwMzM1Nn0.seIcDpp3VMz44Zuziahln1NTI4Hrqv879Hzzp-pUrl0';

const HEADERS = {
  apikey: KEY,
  Authorization: `Bearer ${KEY}`,
  'Content-Type': 'application/json',
};

async function fetchAll(table, select) {
  const rows = [];
  const PAGE = 1000;
  for (let offset = 0; ; offset += PAGE) {
    const url = `${SUPABASE_URL}/${table}?select=${select}&order=id&limit=${PAGE}&offset=${offset}`;
    const res = await fetch(url, { headers: HEADERS });
    if (!res.ok) throw new Error(`${table} HTTP ${res.status}: ${await res.text()}`);
    const batch = await res.json();
    rows.push(...batch);
    if (batch.length < PAGE) break;
  }
  return rows;
}

const fmt = (v) => v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const clients = await fetchAll('clients', 'id,nome_fantasia,bairro,ativo');
const sales = await fetchAll('sales', 'client_id,valor_total');

console.log(`CLIENTS: ${clients.length} | SALES: ${sales.length}`);

// agrupa vendas por cliente
const porCliente = new Map();
for (const s of sales) {
  if (!s.client_id) continue;
  const cur = porCliente.get(s.client_id) || { qtde: 0, soma: 0 };
  cur.qtde += 1;
  cur.soma += Number(s.valor_total) || 0;
  porCliente.set(s.client_id, cur);
}

// monta lista de clientes
const lista = clients.map((c) => {
  const v = porCliente.get(c.id) || { qtde: 0, soma: 0 };
  const media = v.qtde > 0 ? v.soma / v.qtde : 0;
  const liquida = media * 0.6; // subtrai 40%
  return {
    nome: (c.nome_fantasia || '(sem nome fantasia)').trim(),
    bairro: (c.bairro || '').trim() || '(SEM BAIRRO)',
    ativo: c.ativo,
    qtde: v.qtde,
    soma: v.soma,
    media,
    liquida,
  };
});

// agrupa por bairro
const bairros = new Map();
for (const item of lista) {
  const b = item.bairro || '(SEM BAIRRO)';
  if (!bairros.has(b)) bairros.set(b, []);
  bairros.get(b).push(item);
}

const bairroOrdenado = [...bairros.keys()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
const resultado = bairroOrdenado.map((b) => {
  const items = bairros.get(b).sort(
    (x, y) => y.media - x.media || x.nome.localeCompare(y.nome, 'pt-BR'),
  );
  return {
    bairro: b,
    qtdeClientes: items.length,
    somaMediasLiquidas: items.reduce((acc, i) => acc + i.liquida, 0),
    clientes: items,
  };
});

const semVendas = lista.filter((i) => i.qtde === 0).length;
const totalVendas = lista.reduce((acc, i) => acc + i.qtde, 0);
const somaTotal = lista.reduce((acc, i) => acc + i.soma, 0);
const totalLiquido = lista.reduce((acc, i) => acc + i.liquida, 0);

const resumo = {
  geradoEm: new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }),
  totalClientes: lista.length,
  clientesSemVendas: semVendas,
  totalVendas,
  somaTotalVendas: somaTotal,
  faturamentoMedioGeral: totalVendas > 0 ? somaTotal / totalVendas : 0,
  totalLiquidoGeral: totalLiquido,
  bairros: resultado,
};

await Bun.write('scripts/relatorio-faturamento/dados.json', JSON.stringify(resumo, null, 2));

// log de conferência
console.log(`Clientes sem vendas: ${semVendas}`);
console.log(`Total vendas: ${totalVendas} | Soma total: R$ ${fmt(somaTotal)}`);
console.log(`Média geral por venda: R$ ${fmt(resumo.faturamentoMedioGeral)}`);
console.log(`Soma das médias líquidas (-40%): R$ ${fmt(totalLiquido)}`);
console.log(`Bairros: ${resultado.length}`);
for (const b of resultado) {
  console.log(`  ${b.bairro}: ${b.qtdeClientes} clientes | líquido bairro R$ ${fmt(b.somaMediasLiquidas)}`);
}
