import express from 'express';

// 公开课堂模式仍要求 HTTPS 和同源请求。调用额度按可信代理还原后的来源地址统计。
const production = process.env.NODE_ENV === 'production' || !process.argv.includes('--local-http');

export function installRequestGuards(app: express.Express) {
  app.disable('x-powered-by');
  if (production) app.set('trust proxy', 'loopback');
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    if (production && !req.secure) return res.status(403).json({ error: '请使用 HTTPS' });
    // 浏览器跨站表单不能携带此请求头。服务不允许跨域预检。
    if (req.get('X-Debate-Request') !== '1' || (req.get('Sec-Fetch-Site') && req.get('Sec-Fetch-Site') !== 'same-origin')) {
      return res.status(403).json({ error: '请从本站页面访问' });
    }
    res.locals.username = req.ip || req.socket.remoteAddress || 'anonymous';
    next();
  });
}
