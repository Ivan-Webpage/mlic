import { Injectable } from '@angular/core';
import { HttpEvent, HttpHandler, HttpInterceptor, HttpRequest, HttpResponse } from '@angular/common/http';
import { Observable, from, map } from 'rxjs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const ARTICLE_PREFIX = './assets/article/';

/**
 * 只在 server 端（prerender / SSR）使用：文章 .md 直接從 build 產物讀檔。
 *
 * ngx-markdown 會用 HttpClient 抓相對路徑，但 prerender 時沒有網站可連，請求會失敗，
 * 而且錯誤被 <markdown> 元件吃掉，結果產生的 HTML 只有標題與摘要、沒有正文。
 */
@Injectable()
export class ServerArticleInterceptor implements HttpInterceptor {
  intercept(req: HttpRequest<unknown>, next: HttpHandler): Observable<HttpEvent<unknown>> {
    if (req.method !== 'GET' || !req.url.startsWith(ARTICLE_PREFIX)) {
      return next.handle(req);
    }
    // 檔名來自 config.json 的 title，不是使用者輸入
    const file = join(process.cwd(), 'dist/mlic/browser/assets/article', req.url.slice(ARTICLE_PREFIX.length));
    return from(readFile(file, 'utf8')).pipe(
      map(body => new HttpResponse({ body, status: 200, url: req.url }))
    );
  }
}
