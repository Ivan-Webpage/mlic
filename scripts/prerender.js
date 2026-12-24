// 把 prerender-routes.txt 的每條路由渲染成靜態 HTML（dist/mlic/browser/<route>/index.html）。
// 用法：node scripts/prerender.js [--routes-file=prerender-routes.txt] [--output-path=dist/mlic/browser] [--server-bundle=dist/mlic/server/main.js]
//
// 為什麼不用 `ng run mlic:prerender`：那個內建 builder 會「同時」跑 browser＋server 兩個 webpack
// build（Promise.all），兩個 build 一起的記憶體峰值約 1.3GB 以上，在記憶體受限的環境（例如
// UnieAI 雲端沙盒 cgroup 上限 1.5GB）會被 OOM killer 砍掉，就算把 worker 數降到 1 也一樣。
// 因此 deploy.js 改成依序跑 `ng build` → `ng run mlic:server` → 這支腳本，任何時間只有一個
// build 或一個渲染程序。渲染邏輯移植自 @angular-devkit/build-angular 的 prerender builder
// （render-worker.js）：一樣呼叫 server bundle 的 renderApplication、一樣做 critical CSS 內嵌，
// 產出的 HTML 與原本 builder 相同（差別只是一個程序逐頁渲染，沒有多執行緒）。
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');

function argValue(name, fallback) {
  const prefix = `--${name}=`;
  const hit = process.argv.slice(2).find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

const routesFile = path.resolve(root, argValue('routes-file', 'prerender-routes.txt'));
const outputPath = path.resolve(root, argValue('output-path', 'dist/mlic/browser'));
const serverBundlePath = path.resolve(root, argValue('server-bundle', 'dist/mlic/server/main.js'));
const indexFile = 'index.html';

function readRoutes() {
  const routes = new Set();
  for (const line of fs.readFileSync(routesFile, 'utf8').split(/\r?\n/)) {
    const route = line.trim();
    if (route) routes.add(route.startsWith('/') ? route : `/${route}`);
  }
  return [...routes];
}

async function main() {
  for (const f of [routesFile, serverBundlePath, path.join(outputPath, indexFile)]) {
    if (!fs.existsSync(f)) throw new Error(`找不到 ${f}（要先跑 ng build 與 ng run mlic:server）`);
  }

  // 跟原本 builder 一樣：index.original.html 留著當 CSR／SSR 用的原始模板，
  // 已經存在就沿用它（例如重複執行這支腳本），否則把剛 build 好的 index.html 複製一份。
  const originalIndexPath = path.join(outputPath, 'index.original.html');
  if (!fs.existsSync(originalIndexPath)) {
    fs.copyFileSync(path.join(outputPath, indexFile), originalIndexPath);
  }
  const document = fs.readFileSync(originalIndexPath, 'utf8');

  require('zone.js/node');
  const {
    ɵSERVER_CONTEXT,
    AppServerModule,
    renderModule,
    renderApplication,
    default: bootstrapAppFn,
  } = require(serverBundlePath);
  if (!ɵSERVER_CONTEXT) throw new Error(`server bundle 沒有匯出 ɵSERVER_CONTEXT：${serverBundlePath}`);
  const isBootstrapFn = typeof bootstrapAppFn === 'function' && !('ɵmod' in bootstrapAppFn);
  if (isBootstrapFn && typeof renderApplication !== 'function') {
    throw new Error(`server bundle 沒有匯出 renderApplication：${serverBundlePath}`);
  }
  if (!isBootstrapFn && typeof renderModule !== 'function') {
    throw new Error(`server bundle 沒有匯出 renderModule：${serverBundlePath}`);
  }
  const moduleClass = bootstrapAppFn || AppServerModule;
  const platformProviders = [{ provide: ɵSERVER_CONTEXT, useValue: 'ssg' }];

  const { InlineCriticalCssProcessor } = require('@angular/build/private');
  const cssProcessor = new InlineCriticalCssProcessor({ deployUrl: '', minify: true });

  const routes = readRoutes();
  console.log(`Prerendering ${routes.length} route(s) to ${outputPath}...`);
  const started = Date.now();
  let numErrors = 0;
  let done = 0;
  for (const route of routes) {
    let html;
    if (isBootstrapFn) {
      html = await renderApplication(bootstrapAppFn, {
        document,
        url: route,
        platformProviders,
      });
    } else {
      html = await renderModule(moduleClass, {
        document,
        url: route,
        extraProviders: platformProviders,
      });
    }
    const { content, warnings, errors } = await cssProcessor.process(html, { outputPath });
    for (const w of warnings ?? []) console.warn(`[警告] ${route}：${w}`);
    for (const e of errors ?? []) {
      console.error(`[錯誤] ${route}：${e}`);
      numErrors++;
    }
    const outputFolderPath = path.join(outputPath, route);
    fs.mkdirSync(outputFolderPath, { recursive: true });
    fs.writeFileSync(path.join(outputFolderPath, indexFile), content);
    done++;
    if (done % 25 === 0 || done === routes.length) {
      console.log(`  ${done}/${routes.length} 頁（${((Date.now() - started) / 1000).toFixed(1)} 秒）`);
    }
  }
  if (numErrors > 0) throw new Error(`Rendering failed with ${numErrors} errors.`);
  console.log(`Prerendering complete: ${routes.length} routes（${((Date.now() - started) / 1000).toFixed(1)} 秒）`);
}

main().catch((err) => {
  console.error('❌ Prerender 失敗：', err && err.message ? err.message : err);
  process.exit(1);
});
