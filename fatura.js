// Interpreta o texto lido de uma fatura de supermercado (Lidl, Continente, Pingo Doce, Aldi, Mercadona...).
// Não depende de nenhuma loja em particular: procura linhas "nome ... preço" e linhas "N x preço".
(function (root) {
  const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

  // Linhas que nunca são produtos.
  const IGNORE = /\b(saco (plastico|reutilizavel|papel|de caixa)|total|subtotal|troco|iva|nif|contribuinte|multibanco|numerario|cartao|desconto|poupanca|cupao|cupoes|pagamento|entregue|artigos|fatura|simplificada|data|hora|atcud|visa|mbway|dinheiro|resumo|incidencia|taxa|obrigado|loja|telefone|tel|cliente|pontos|vale|arredondamento|lidl plus|operador|caixa|terminal|referencia|original|duplicado|processado|software|certificado|www|pt\d)\b/;
  // Aceita 12,34 / 1234,56 / 1.234,56 sem confundir o ponto dos milhares.
  const price = '((?:\\d{1,3}(?:\\.\\d{3})+|\\d{1,4})[.,]\\d{2})';
  const toNum = s => {
    let value = String(s).replace(/\\s/g, '');
    if (/^\\d{1,3}(?:\\.\\d{3})+[.,]\\d{2}$/.test(value)) value = value.replace(/\\./g, '');
    return Number(value.replace(',', '.'));
  };

  // Depois do preço pode vir lixo da leitura (pontos, dois pontos) e o código do IVA (A, B, 1, 23%).
  const ITEM = new RegExp('^(.*?[A-Za-z\\u00C0-\\u00FF].*?)\\s+' + price + '[\\s.,:;\'"|!*]*(?:[A-Za-z\\u00C0-\\u00FF]|\\d{1,2}\\s*%?)?[\\s.,:;\'"|!*]*$');
  const QTY = new RegExp('^(\\d{1,3})\\s*[xX\\u00D7*]\\s*' + price + '(?:\\s+' + price + ')?');
  const WEIGHT = /\d+[.,]\d{3}\s*(kg|g)\b/i;

  function clean(name) {
    let n = String(name).replace(/[|_~`^]+/g, ' ').replace(/^[\d\s.\-]{4,}\s+(?=[A-Za-z])/, '').replace(/\s+/g, ' ').trim();
    n = n.replace(/[^A-Za-z0-9\u00C0-\u00FF%().,\/&+ -]+/g, '').trim();
    n = n.toLowerCase();
    return n.charAt(0).toUpperCase() + n.slice(1);
  }

  function parse(text) {
    const lines = String(text || '').split(/\r?\n/).map(l => l.replace(/[€]/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
    const items = [];
    let total = null;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i], n = norm(line);

      if (/\btotal\b/.test(n) && !/\bsubtotal\b/.test(n)) {
        const found = (line.match(new RegExp(price, 'g')) || []);
        const next = (lines[i + 1] || '').match(new RegExp('^' + price + '$'));
        const v = found.length ? toNum(found[found.length - 1]) : (next ? toNum(next[1]) : null);
        if (v !== null && (total === null || /pagar/.test(n))) total = v;
        continue;
      }
      if (IGNORE.test(n) || /-\s?\d+[.,]\d{2}/.test(line)) continue;

      const q = line.match(QTY);
      if (q && items.length) {
        const last = items[items.length - 1];
        const qty = parseInt(q[1], 10), unit = toNum(q[2]);
        if (qty >= 1 && qty <= 99 && !last.fixedQty) {
          last.qty = qty;
          last.fixedQty = true;
          // Se o preço da linha do produto for o total, mantém; se for o unitário, recalcula.
          last.unit = unit;
          last.total = q[3] ? toNum(q[3]) : (Math.abs(last.total - unit * qty) < 0.03 ? last.total : Math.round(unit * qty * 100) / 100);
        }
        continue;
      }
      if (WEIGHT.test(line) && items.length && !ITEM.test(line.replace(WEIGHT, ''))) continue;

      const m = line.match(ITEM);
      if (!m) continue;
      const name = clean(m[1]);
      if (name.replace(/[^A-Za-z\u00C0-\u00FF]/g, '').length < 3) continue;
      const value = toNum(m[2]);
      items.push({raw:m[1].trim(), name, qty:1, unit:value, total:value, fixedQty:false});
    }

    if (total === null && items.length) total = Math.round(items.reduce((s, x) => s + x.total, 0) * 100) / 100;
    return {items: items.map(({fixedQty, ...rest}) => rest), total};
  }

  const api = {parse, norm};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Fatura = api;
})(typeof window !== 'undefined' ? window : globalThis);
