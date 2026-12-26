// work4-tsukiawase.html 内の <script> を、ブラウザなしで読み込むテスト用ヘルパー。
// DOM(document など)は何でも受け付けるダミーに差し替え、純粋なロジックだけを検証する。
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeStub() {
  const fn = function () {};
  const stub = new Proxy(fn, {
    get: (_, prop) => (prop === Symbol.toPrimitive ? () => '' : stub),
    apply: () => stub,
    construct: () => stub,
    set: () => true,
  });
  return stub;
}

function loadApp() {
  const html = fs.readFileSync(path.join(__dirname, '..', 'work4-tsukiawase.html'), 'utf8');
  // 保管済みのテスト対象だけを読み、単独行の本体タグが一組でなければ停止。
  const lines = html.replaceAll('\r\n', '\n').split('\n');
  const start = lines.indexOf('<script>');
  const end = lines.indexOf('</script>', start + 1);
  if (start < 0 || start !== lines.lastIndexOf('<script>') ||
      end <= start + 1 || end !== lines.lastIndexOf('</script>')) {
    throw new Error('本体スクリプトを一意に特定できません');
  }
  const code = lines.slice(start + 1, end).join('\n');
  const stub = makeStub();
  const ctx = vm.createContext({ document: stub, window: stub, navigator: stub, console, TextDecoder });
  vm.runInContext(code, ctx);
  // let で宣言された状態変数(dataA など)にテストから触れるようにする
  ctx.setData = (a, b) => {
    Object.assign(ctx, { __a: a, __b: b });
    vm.runInContext('dataA = __a; dataB = __b;', ctx);
  };
  // 結果コピー用の状態(lastResults)をテストから差し込む
  ctx.setResults = (results) => {
    Object.assign(ctx, { __r: results });
    vm.runInContext('lastResults = __r;', ctx);
  };
  return ctx;
}

module.exports = { loadApp };
