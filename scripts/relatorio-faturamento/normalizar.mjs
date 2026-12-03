// NORMALIZAÇÃO DE BAIRROS — agrupa grafias diferentes do mesmo bairro
// Ex.: CENTRO / Centro / CENTRO' -> Centro; 1 DISTRITO / PRIMEIRO DISTRITO -> Primeiro Distrito
// "0" e "" viram (SEM BAIRRO). Saída: dados_normalizados.json
const dados = JSON.parse(await Bun.file('scripts/relatorio-faturamento/dados.json').text());

function stripAccents(s) {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

const keyOverrides = {
  '1 DISTRITO': 'PRIMEIRO DISTRITO',
  'VL TAINHAS': 'TAINHAS',
  'VILA TAINHAS': 'TAINHAS',
  'NUCLEO URBANO DO APANHADOR': 'APANHADOR',
  'KAYZER': 'KAYSER',
  'OSWALDO KROEFF': 'OSVALDO KROEFF',
  'VILA OSWALDO KROEFF': 'OSVALDO KROEFF',
  'DISTRITO ARATINGA': 'ARATINGA',
};

function normKey(raw) {
  let k = stripAccents(String(raw || '')).toUpperCase().trim();
  k = k.replace(/['"`.\u00ba\u00B0]+$/g, '');
  k = k.replace(/\s+/g, ' ');
  if (k.startsWith('BAIRRO ')) k = k.slice(7).trim();
  if (k === '0' || k === '') k = '(SEM BAIRRO)';
  if (keyOverrides[k]) k = keyOverrides[k];
  return k;
}

function hasAccent(s) {
  return stripAccents(s) !== s;
}

function isMixedCase(s) {
  return s !== s.toUpperCase() && s !== s.toLowerCase();
}

function prettyTitle(s) {
  // Capitaliza palavras mantendo conectivos minúsculos (de, da, do, dos, das, e)
  const conectivos = new Set(['de', 'da', 'do', 'dos', 'das', 'e', 'em', 'na', 'no', 'ao', 'a', 'o']);
  return s
    .toLowerCase()
    .split(' ')
    .map((w, i) => {
      if (i > 0 && conectivos.has(w)) return w;
      return w.charAt(0).toUpperCase() + w.slice(1);
    })
    .join(' ');
}

// display escolhido por grupo: override manual > variante mista com acento > variante mista > mais frequente > pretty da variante caps
const manualDisplay = {
  '(SEM BAIRRO)': '(SEM BAIRRO)',
  'CIPO': 'Cipó',
  'RINCAO': 'Rincão',
  'VICENTINA': 'Vicentina',
  'IMIGRANTE': 'Imigrante',
  'JACAREZINHO': 'Jacarezinho',
  'MARIA GORETTI': 'Maria Goretti',
  'TAINHAS': 'Tainhas',
  'APANHADOR': 'Apanhador',
  'SANTO ANTONIO': 'Santo Antônio',
  'GRANJA UNIAO': 'Granja União',
  'VARZEA DO CEDRO': 'Várzea do Cedro',
  'BARRA DO JACARE': 'Barra do Jacaré',
  'AREA RURAL DE FARROUPILHA': 'Área Rural de Farroupilha',
  'BELA VISTA': 'Bela Vista',
  'BELVEDERE': 'Belvedere',
  'CAMPO DO MEIO': 'Campo do Meio',
  'DE LAZZER': 'De Lazzer',
  'LAJEADO GRANDE': 'Lajeado Grande',
  'PLANALTO': 'Planalto',
  'POLO': 'Polo',
  'PORTEIRINHA': 'Porteirinha',
  'PEDRAS BRANCAS': 'Pedras Brancas',
  'RONDINHA': 'Rondinha',
  'ROTA DO SOL': 'Rota do Sol',
  'SANTA ISABEL': 'Santa Isabel',
  'SAO FRANCISCO': 'São Francisco',
  'SAO LEOPOLDO': 'São Leopoldo',
  'SAO LUIZ': 'São Luiz',
  'SAO ROQUE': 'São Roque',
  'SAO VALENTIN': 'São Valentim',
  'SEGUNDO DISTRITO': 'Segundo Distrito',
  'UNIDOS': 'Unidos',
  'VILA JANSEN': 'Vila Jansen',
  'VILA NOVA': 'Vila Nova',
  'VILA SANTANA': 'Vila Santana',
  'VILA SAO JOAO 1 DISTRITO': 'Vila São João 1º Distrito',
  'VILA UNIDOS': 'Vila Unidos',
  'BRITADEIRA': 'Britadeira',
  'PRIMEIRO DISTRITO': 'Primeiro Distrito',
  'CENTRO ADMINISTRATIVO': 'Centro Administrativo',
  'MONTE PASQUAL': 'Monte Pasqual',
  'NOVA MILANO': 'Nova Milano',
  'PARQUE': 'Parque',
  'PIEDADE': 'Piedade',
  'PRESIDENTE VARGAS': 'Presidente Vargas',
  'MEDIANEIRA': 'Medianeira',
  'SANTA CATARINA': 'Santa Catarina',
  'SAO JOSE': 'São José',
  'OSVALDO KROEFF': 'Osvaldo Kroeff',
  'ARATINGA': 'Aratinga',
  'KAYSER': 'Kayser',
  'PRIMEIRO': 'Primeiro (conferir cadastro)',
  'O': 'O (conferir cadastro)',
};

// agrupa por chave normalizada
const grupos = new Map();
for (const b of dados.bairros) {
  for (const c of b.clientes) {
    const k = normKey(b.bairro);
    if (!grupos.has(k)) grupos.set(k, { clientes: [], rawCounts: new Map() });
    const g = grupos.get(k);
    g.clientes.push(c);
    const raw = b.bairro;
    g.rawCounts.set(raw, (g.rawCounts.get(raw) || 0) + 1);
  }
}

function escolheDisplay(key, rawCounts) {
  if (manualDisplay[key]) return manualDisplay[key];
  const raws = [...rawCounts.keys()];
  const comAcento = raws.filter(hasAccent);
  const mistas = raws.filter(isMixedCase);
  const pool = comAcento.length > 0 ? comAcento : mistas.length > 0 ? mistas : raws;
  // mais frequente no pool; desempate: maior string, depois alfabética
  pool.sort((a, b) => (rawCounts.get(b) - rawCounts.get(a)) || (b.length - a.length) || a.localeCompare(b, 'pt-BR'));
  const escolhida = pool[0];
  if (!isMixedCase(escolhida) && !hasAccent(escolhida)) return prettyTitle(escolhida);
  return escolhida;
}

const bairros = [];
for (const [key, g] of grupos) {
  const clientes = g.clientes.sort(
    (x, y) => y.media - x.media || x.nome.localeCompare(y.nome, 'pt-BR'),
  );
  bairros.push({
    key,
    bairro: escolheDisplay(key, g.rawCounts),
    grafias: [...g.rawCounts.keys()].sort((a, b) => a.localeCompare(b, 'pt-BR')),
    qtdeClientes: clientes.length,
    qtdeComVendas: clientes.filter((c) => c.qtde > 0).length,
    somaMediasLiquidas: clientes.reduce((acc, c) => acc + c.liquida, 0),
    clientes,
  });
}

// ordem alfabética, (SEM BAIRRO) por último
bairros.sort((a, b) => {
  if (a.key === '(SEM BAIRRO)') return 1;
  if (b.key === '(SEM BAIRRO)') return -1;
  return a.bairro.localeCompare(b.bairro, 'pt-BR');
});

// resumo por bairro ordenado por líquido desc
const resumoBairros = [...bairros]
  .sort((a, b) => b.somaMediasLiquidas - a.somaMediasLiquidas);

const saida = {
  geradoEm: dados.geradoEm,
  totalClientes: dados.totalClientes,
  clientesSemVendas: dados.clientesSemVendas,
  totalVendas: dados.totalVendas,
  somaTotalVendas: dados.somaTotalVendas,
  faturamentoMedioGeral: dados.faturamentoMedioGeral,
  totalLiquidoGeral: dados.totalLiquidoGeral,
  qtdeBairros: bairros.length,
  resumoBairros: resumoBairros.map((b) => ({
    bairro: b.bairro,
    qtdeClientes: b.qtdeClientes,
    qtdeComVendas: b.qtdeComVendas,
    somaMediasLiquidas: b.somaMediasLiquidas,
  })),
  bairros,
};

await Bun.write('scripts/relatorio-faturamento/dados_normalizados.json', JSON.stringify(saida, null, 2));

console.log(`Bairros crus: ${dados.bairros.length} -> normalizados: ${bairros.length}`);
console.log(`Clientes: ${saida.totalClientes} | Vendas: ${saida.totalVendas} | Líquido geral: R$ ${dados.totalLiquidoGeral.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`);
for (const b of resumoBairros.slice(0, 12)) {
  console.log(`  ${b.bairro}: ${b.qtdeClientes} clientes | R$ ${b.somaMediasLiquidas.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`);
}
