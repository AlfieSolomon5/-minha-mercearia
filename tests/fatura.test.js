const test = require('node:test');
const assert = require('node:assert/strict');
const Fatura = require('../fatura.js');

test('interpreta preços portugueses com separador de milhares', () => {
  const result = Fatura.parse('ARROZ 1.234,56\nTOTAL 1.234,56');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].name, 'Arroz');
  assert.equal(result.items[0].unit, 1234.56);
  assert.equal(result.total, 1234.56);
});

test('interpreta preços decimais e soma vários produtos', () => {
  const result = Fatura.parse('LEITE 1,09\nBANANA 1,49\nTOTAL 2,58');
  assert.deepEqual(result.items.map(item => item.unit), [1.09, 1.49]);
  assert.equal(result.total, 2.58);
});

test('associa uma linha de quantidade ao produto anterior', () => {
  const result = Fatura.parse('LEITE MEIO GORDO 1,20\n2 x 1,20 2,40\nTOTAL 2,40');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].qty, 2);
  assert.equal(result.items[0].unit, 1.2);
  assert.equal(result.items[0].total, 2.4);
});

test('ignora NIF e sacos como linhas de produto', () => {
  const result = Fatura.parse('LIDL\nNIF 123456789\nSACO PLASTICO 0,10\nTOTAL 0,10');
  assert.equal(result.items.length, 0);
  assert.equal(result.total, 0.1);
});

test('prefere o total a pagar ao subtotal', () => {
  const result = Fatura.parse('SUBTOTAL 3,50\nMAÇÃ KG 1,50\nTOTAL A PAGAR 1,50');
  assert.equal(result.items.length, 1);
  assert.equal(result.total, 1.5);
});
