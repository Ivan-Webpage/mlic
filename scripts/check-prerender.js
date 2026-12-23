// 部署前檢查：每篇文章的靜態 HTML 都必須含有正文，否則以錯誤碼結束，讓 deploy.js 中止。
// （正文載入失敗時 Angular 不會報錯，只會產生沒有內文的頁面，所以要另外檢查）
// 用法：node scripts/check-prerender.js [文章id ...]，不帶 id 就檢查全部。
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const articles = JSON.parse(fs.readFileSync(path.join(root, 'src/assets/config.json'), 'utf8')).article;
const ids = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(articles);

const failed = [];
for (const id of ids) {
  const { classification, title } = articles[id];
  const file = path.join(root, 'dist/mlic/browser/classification', classification, id, 'index.html');
  const html = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const body = (html.match(/<markdown[^>]*>([\s\S]*?)<\/markdown>/) || ['', ''])[1];
  const text = body.replace(/<[^>]+>/g, '').trim();
  if (!text) failed.push(`${id} ${title}`); // 有些課程單元原稿只有一句話，所以只擋完全空白
}

if (failed.length) {
  console.error(`❌ ${failed.length} 篇文章的靜態頁面沒有正文：\n${failed.join('\n')}`);
  process.exit(1);
}
console.log(`靜態頁面正文檢查通過，共 ${ids.length} 篇`);
