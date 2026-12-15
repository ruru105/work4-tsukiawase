const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp } = require('./load.js');

const app = loadApp();
// vm内で作られた配列・オブジェクトと比べるため、JSONにしてから厳密比較する
const same = (actual, expected) => assert.deepStrictEqual(JSON.parse(JSON.stringify(actual)), expected);

test('esc: HTMLとして解釈される文字を変換する', () => {
  assert.equal(app.esc('<b>"a"&\'</b>'), '&lt;b&gt;&quot;a&quot;&amp;&#39;&lt;/b&gt;');
  assert.equal(app.esc(null), '');
  assert.equal(app.esc(12), '12');
});

test('parseCSV: 基本・BOM・CRLF・空行・クォート', () => {
  const r = app.parseCSV('﻿氏名,金額\r\n"山田, 太郎","1,000"\r\n\r\n花子,"a""b"\r\n');
  same(r.headers, ['氏名', '金額']);
  same(r.data, [['山田, 太郎', '1,000'], ['花子', 'a"b']]);
});

test('parseCSV: 引用符内のセル内改行で行が割れない(LF / CRLF / CR)', () => {
  const expected = [['山田', '東京都\n新宿区', '1,000'], ['花子', '大阪府', '2,000']];
  for (const nl of ['\n', '\r\n', '\r']) {
    const text = '氏名,住所,金額' + nl + '山田,"東京都' + nl + '新宿区","1,000"' + nl + '花子,大阪府,"2,000"' + nl;
    const r = app.parseCSV(text);
    same(r.headers, ['氏名', '住所', '金額']);
    same(r.data, expected);
  }
});

test('parseCSV: 末尾に改行がなくても最終行を読む', () => {
  const r = app.parseCSV('a,b\n1,"x\ny"');
  same(r.data, [['1', 'x\ny']]);
});

test('decodeCsvBytes: UTF-8(BOM付き含む)とExcel標準のShift_JIS系を読み分ける', () => {
  const utf8 = Buffer.from('氏名,金額\n山田,100\n', 'utf8');
  assert.equal(app.decodeCsvBytes(utf8), '氏名,金額\n山田,100\n');
  const withBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8]);
  assert.equal(app.parseCSV(app.decodeCsvBytes(withBom)).headers[0], '氏名');
  // Shift_JIS系(Excelの「CSV(コンマ区切り)」)。「氏名,点」+改行
  const sjis = Buffer.from([0x8e, 0x81, 0x96, 0xbc, 0x2c, 0x93, 0x5f, 0x0a]);
  assert.equal(app.decodeCsvBytes(sjis), '氏名,点\n');
});

test('decodeCsvBytes: どちらでも読めない場合は null', () => {
  assert.equal(app.decodeCsvBytes(Buffer.from([0x81, 0x20])), null);
});

test('parseCSV: 空入力でも落ちない', () => {
  const r = app.parseCSV('');
  same(r.headers, []);
  same(r.data, []);
});

test('cleanData: 列数不足の補完・列数超過の警告', () => {
  const p = { headers: ['a', 'b', 'c'], data: [['1', '2'], ['1', '2', '3', '4']] };
  const rep = app.cleanData(p);
  same(p.data[0], ['1', '2', '']);
  assert.ok(rep.issues.some((i) => i.type === 'fixed' && i.msg.includes('2行目')));
  assert.ok(rep.issues.some((i) => i.type === 'warn' && i.msg.includes('3行目')));
});

test('cleanData: 補完の表示は「補完前→補完後」の列数になる', () => {
  const p = { headers: ['a', 'b', 'c', 'd'], data: [['1'], ['2', 'x', 'y', 'z'], ['3', 'x']] };
  const rep = app.cleanData(p);
  same(p.data[0], ['1', '', '', '']);
  same(p.data[2], ['3', 'x', '', '']);
  const fixed = rep.issues.filter((i) => i.type === 'fixed').map((i) => i.msg);
  assert.ok(fixed.includes('2行目: 列数不足を補完（1→4列）'), fixed.join(' / '));
  assert.ok(fixed.includes('4行目: 列数不足を補完（2→4列）'), fixed.join(' / '));
});

test('cleanData: 完全重複と空行を除去する', () => {
  const p = { headers: ['a', 'b'], data: [['1', '2'], ['1', '2'], ['', ''], ['3', '4']] };
  const rep = app.cleanData(p);
  same(p.data, [['1', '2'], ['3', '4']]);
  assert.equal(rep.original, 4);
  assert.equal(rep.final, 2);
  assert.ok(rep.issues.some((i) => i.msg.includes('完全重複 1行')));
  assert.ok(rep.issues.some((i) => i.msg.includes('空行 1行')));
});

test('cleanData: セルの境界が違う行は別の行として残す(タブ区切りの連結で衝突しない)', () => {
  // 「北[タブ]営業 / 確認済」と「北 / 営業[タブ]確認済」は、セルをタブでつなぐと同じ文字列になる
  const p = { headers: ['a', 'b'], data: [['北\t営業', '確認済'], ['北', '営業\t確認済']] };
  const rep = app.cleanData(p);
  same(p.data, [['北\t営業', '確認済'], ['北', '営業\t確認済']]);
  assert.equal(rep.final, 2);
  assert.ok(!rep.issues.some((i) => i.msg.includes('完全重複')));
  // 本当に同じ行は、これまでどおり除去する
  const q = { headers: ['a', 'b'], data: [['北\t営業', '確認済'], ['北\t営業', '確認済']] };
  app.cleanData(q);
  assert.equal(q.data.length, 1);
});

test('makeMatchKey: セルの境界が違う組み合わせは別のキーになる(区切り文字の衝突)', () => {
  // 表A「北|営業 / 確認済」と表B「北 / 営業|確認済」は、'|' でつなぐと同じ文字列になる
  const keyA = app.makeMatchKey(['北|営業', '確認済'], [0, 1]);
  const keyB = app.makeMatchKey(['北', '営業|確認済'], [0, 1]);
  assert.notEqual(keyA, keyB);
  // 同じセルの組み合わせは、全角半角・異体字をそろえたうえで同じキーになる
  assert.equal(app.makeMatchKey(['渡邊', 'Ａ'], [0, 1]), app.makeMatchKey(['渡辺', 'a'], [0, 1]));
  // 列の指定に従い、範囲外・空のセルでも落ちない
  assert.equal(app.makeMatchKey(['x'], [0, 1]), app.makeMatchKey(['x', ''], [0, 1]));
});

// Excelの貼り付けと同じ規則で、タブ区切りテキストを行・列に読み戻す(引用符で囲んだセルは、中のタブ・改行・引用符をそのまま持つ)
function parseTsvLikeExcel(text) {
  const rows = [];
  let row = [], cell = '', i = 0, quoted = false;
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 2; continue; }
      if (ch === '"') { quoted = false; i++; continue; }
      cell += ch; i++; continue;
    }
    if (ch === '"' && cell === '') { quoted = true; i++; continue; }
    if (ch === '\t') { row.push(cell); cell = ''; i++; continue; }
    if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; continue; }
    cell += ch; i++;
  }
  row.push(cell); rows.push(row);
  return rows;
}

function setupCopyData(cellsList) {
  app.setData({ headers: ['氏名', '部署'], data: [] }, { headers: ['名前', '部署'], data: [] });
  app.setResults(cellsList.map((row) => ({ severity: 'ok', type: 'ok', rowA: row, rowB: row, reasons: ['一致'], action: '' })));
}

test('toSheetCell: 特殊文字を含むセルだけを引用符で囲み、引用符は二重にする', () => {
  assert.equal(app.toSheetCell('山田', '\t'), '山田');
  // タブ区切りでは、セル内のタブは空白に置き換える(Excelは貼り付け時にタブを捨てて単語がつながるため)
  assert.equal(app.toSheetCell('北\t営業', '\t'), '北 営業');
  assert.equal(app.toSheetCell('北\t営業', ','), '"北\t営業"');
  assert.equal(app.toSheetCell('東京都\n新宿区', '\t'), '"東京都\n新宿区"');
  assert.equal(app.toSheetCell('a\rb', '\t'), '"a\rb"');
  assert.equal(app.toSheetCell('"重要"顧客', '\t'), '"""重要""顧客"');
  // 区切りでない文字は囲まない(タブ区切りではカンマは普通の文字)
  assert.equal(app.toSheetCell('山田, 太郎', '\t'), '山田, 太郎');
  assert.equal(app.toSheetCell('山田, 太郎', ','), '"山田, 太郎"');
  assert.equal(app.toSheetCell(undefined, '\t'), '');
});

test('toSheetCell: 先頭が = + - @ のセルは数式にならないよう先頭に \' を付ける(数値は除く)', () => {
  assert.equal(app.toSheetCell('=1+1', '\t'), "'=1+1");
  assert.equal(app.toSheetCell('+81-90-1234-5678', '\t'), "'+81-90-1234-5678");
  assert.equal(app.toSheetCell('@SUM(A1)', '\t'), "'@SUM(A1)");
  assert.equal(app.toSheetCell('-cmd|x', '\t'), "'-cmd|x");
  // 普通の数値(負の数を含む)は、そのまま数値として貼り付けたい
  assert.equal(app.toSheetCell('-2000', '\t'), '-2000');
  assert.equal(app.toSheetCell('1500', '\t'), '1500');
  assert.equal(app.toSheetCell('090-1234-5678', '\t'), '090-1234-5678');
});

test('buildResultsText(タブ区切り): タブ・改行・引用符を含むセルでも行と列がずれない', () => {
  const cells = [
    ['山田', '営業'],
    ['北\t営業', '確認済'],
    ['鈴木', '東京都\n新宿区'],
    ['佐藤', '"重要"顧客'],
  ];
  setupCopyData(cells);
  const rows = parseTsvLikeExcel(app.buildResultsText('\t'));
  assert.equal(rows.length, 1 + cells.length);                      // ヘッダ + データ行(行が割れない)
  rows.forEach((r) => assert.equal(r.length, 9));                   // 全行9列(列がずれない)
  cells.forEach((c, i) => {
    const want = c.map((v) => v.replace(/\t/g, ' '));                // セル内のタブは空白になる
    assert.equal(rows[i + 1][2], want[0]);                           // 表A 1列目
    assert.equal(rows[i + 1][3], want[1]);                           // 表A 2列目
    assert.equal(rows[i + 1][5], want[0]);                           // 表B 1列目
    assert.equal(rows[i + 1][6], want[1]);                           // 表B 2列目
  });
});

test('buildResultsText: 先頭が = のセルは、Excelで数式として実行されない', () => {
  setupCopyData([['=1+1', '営業']]);
  const rows = parseTsvLikeExcel(app.buildResultsText('\t'));
  assert.equal(rows[1][2], "'=1+1");
});

test('buildResultsText(CSV): 同じセルでも、読み戻して元の値になる', () => {
  const cells = [['北,営業', '確認済'], ['鈴木', '東京都\n新宿区'], ['佐藤', '"重要"顧客']];
  setupCopyData(cells);
  const parsed = app.parseCSV(app.buildResultsText(','));
  assert.equal(parsed.data.length, cells.length);
  cells.forEach((c, i) => {
    assert.equal(parsed.data[i][2], c[0]);
    assert.equal(parsed.data[i][3], c[1]);
  });
});

test('normalize: 全角半角・空白・ハイフン・大文字小文字をそろえる', () => {
  assert.equal(app.normalize('ＡＢＣ　０９０ー１２３４'), 'abc090-1234');
  assert.equal(app.normalize(' Tel '), 'tel');
  assert.equal(app.normalize(5), '5');
});

test('kanjiNormalize: 異体字・名前の表記ゆれを同一視する', () => {
  assert.equal(app.kanjiNormalize('渡邊'), app.kanjiNormalize('渡辺'));
  assert.equal(app.kanjiNormalize('齋藤'), app.kanjiNormalize('斎藤'));
  assert.equal(app.kanjiNormalize('裕子'), app.kanjiNormalize('優子'));
  assert.notEqual(app.kanjiNormalize('山田'), app.kanjiNormalize('山本'));
});

test('describeColumnMatching: 同じ列・片方にだけある列に分ける', () => {
  const m = app.describeColumnMatching(['氏名', 'コース', '電話番号'], ['名前', 'コース', '備考']);
  same(m.pairs, [['氏名', '名前'], ['コース', 'コース']]);
  same(m.onlyA, ['電話番号']);
  same(m.onlyB, ['備考']);
});

test('describeColumnMatching: 対応する列が1つもない場合', () => {
  const m = app.describeColumnMatching(['a', 'b'], ['x', 'y']);
  same(m.pairs, []);
  same(m.onlyA, ['a', 'b']);
  same(m.onlyB, ['x', 'y']);
});

test('samples: サンプルCSVが読み込め、列の対応も取れる', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'samples', f), 'utf8');
  const a = app.parseCSV(read('sample_表A_申込名簿.csv'));
  const b = app.parseCSV(read('sample_表B_入金表.csv'));
  assert.equal(a.data.length, 12);
  assert.equal(b.data.length, 13);
  same(a.headers, ['氏名', 'コース', '金額', '電話番号']);
  const m = app.describeColumnMatching(a.headers, b.headers);
  assert.equal(m.pairs.length, 4);
});

test('findMatchingCol: 完全一致・正規化一致・同義語・該当なし', () => {
  assert.equal(app.findMatchingCol('氏名', ['氏名', 'x']), '氏名');
  assert.equal(app.findMatchingCol('TEL', ['ｔｅｌ']), 'ｔｅｌ');
  assert.equal(app.findMatchingCol('氏名', ['名前', 'x']), '名前');
  assert.equal(app.findMatchingCol('電話番号', ['TEL']), 'TEL');
  assert.equal(app.findMatchingCol('住所', ['氏名']), null);
});

test('classifyResult: 一致は ok', () => {
  same(app.classifyResult({ type: 'ok' }), { severity: 'ok', category: '一致', action: '—' });
});

test('classifyResult: 理由ごとの分類', () => {
  const c = (reason) => app.classifyResult({ type: 'ng', reasons: [reason] });
  assert.equal(c('表Aにのみ存在').category, '未入金');
  assert.equal(c('表Aにのみ存在').severity, 'critical');
  assert.equal(c('表Bにのみ存在').category, '照合不能');
  assert.equal(c('金額過少 (-100円)').category, '金額不足');
  assert.equal(c('金額過多 (+100円)').category, '金額過多');
  assert.equal(c('氏名: 値が異なる「a」↔「b」').category, 'データ不一致');
  assert.equal(c('同姓同名のため判断できません').category, '同姓同名');
  assert.equal(c('電話: 電話列に電話番号でない値').category, '入力ミス');
  assert.equal(c('氏名: 表記ゆれ「a」↔「b」').severity, 'info');
});

test('classifyResult: 複数の理由は最も重い分類を採用する', () => {
  const r = app.classifyResult({ type: 'ng', reasons: ['氏名: 表記ゆれ', '金額過少 (-1円)'] });
  assert.equal(r.severity, 'critical');
  assert.equal(r.category, '金額不足');
});

test('classifyResult: 未知の理由は要確認(warning)', () => {
  const r = app.classifyResult({ type: 'ng', reasons: ['未知'] });
  same(r, { severity: 'warning', category: '要確認', action: '個別確認' });
});

function setupTables() {
  app.setData(
    { headers: ['氏名', '電話', 'コース', '金額'], data: [] },
    { headers: ['名前', '電話番号', 'コース', '金額'], data: [] }
  );
  return { 氏名: '名前', 電話: '電話番号', コース: 'コース', 金額: '金額' };
}

test('compareRows: 完全一致は差分なし', () => {
  const colMap = setupTables();
  same(app.compareRows(['山田', '090-1', 'A', '1000'], ['山田', '090-1', 'A', '1000'], colMap, {}), []);
});

test('compareRows: 表記ゆれ(全角半角・異体字)', () => {
  const colMap = setupTables();
  const d = app.compareRows(['渡邊', '090-1', 'A', '1000'], ['渡辺', '０９０-１', 'A', '1000'], colMap, {});
  assert.equal(d.length, 2);
  assert.ok(d.every((x) => x.includes('表記ゆれ')));
});

test('compareRows: 値の違いと電話列の不正値', () => {
  const colMap = setupTables();
  const d = app.compareRows(['山田', '090-1', 'A', '1000'], ['山本', 'なし', 'B', '1000'], colMap, {});
  assert.ok(d.some((x) => x.startsWith('氏名: 値が異なる')));
  assert.ok(d.some((x) => x.includes('電話番号でない値')));
  assert.ok(d.some((x) => x.startsWith('コース: 値が異なる')));
});

test('compareRows: 金額の過少・過多・適正', () => {
  const colMap = setupTables();
  const price = { A: 1000 };
  const low = app.compareRows(['x', '1', 'A', '1000'], ['x', '1', 'A', '800'], colMap, price);
  assert.ok(low.some((x) => x.includes('過少') && x.includes('-200')));
  const high = app.compareRows(['x', '1', 'A', '1000'], ['x', '1', 'A', '1500'], colMap, price);
  assert.ok(high.some((x) => x.includes('過多') && x.includes('+500')));
  const ok = app.compareRows(['x', '1', 'A', '1000'], ['x', '1', 'A', '1000'], colMap, price);
  same(ok, []);
});

test('extractSpreadsheetId: URL・ID直接・不正値', () => {
  const id = 'abcdefghijklmnopqrstuvwxyz0123456789';
  assert.equal(app.extractSpreadsheetId('https://docs.google.com/spreadsheets/d/' + id + '/edit'), id);
  assert.equal(app.extractSpreadsheetId(' ' + id + ' '), id);
  assert.equal(app.extractSpreadsheetId('short'), null);
});

test('sheetErrorMessage: コードごとのメッセージと既定値', () => {
  assert.match(app.sheetErrorMessage({ code: 'needs_reauth' }), /再認証/);
  assert.match(app.sheetErrorMessage({ code: 'tool_error' }), /書き込みに失敗/);
  assert.match(app.sheetErrorMessage({ code: 'cancelled' }), /キャンセル/);
  assert.match(app.sheetErrorMessage(null), /通信エラー/);
  assert.equal(app.pad2(5), '05');
});
