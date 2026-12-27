# 稔知 EVOVA ClassMate 课堂辩论

React、Vite、Express 和 Node.js 24。生产部署请阅读 [新服务器部署说明](deploy/README.md)。

## 本地开发

使用 Node.js 24，在项目根目录运行以下命令。

```sh
npm ci --ignore-scripts
npm run server:build
npm run account -- add teacher
npm run dev
```

在交互终端保存生成的密码，用浏览器打开 http://127.0.0.1:3001 登录。开发模式只允许本机使用，后端监听 127.0.0.1:8787。没有内置账号或线上注册入口。

模型凭证从进程环境变量读取，也可以用 `DEBATE_SECRETS_FILE` 指向独立 JSON 文件。未指定文件时兼容 `server/secrets.json`。不要复用曾部署在可疑主机上的密钥。只复制 .env 文件不会自动加载配置。

## 本地验证

```sh
npm test
npx tsc --noEmit
npm run build
python deploy/package.py
```

测试使用临时 SQLite 数据库和模拟上游，不请求真实模型。最后一行用 Python 3 生成部署包，按清单收录编译结果和配置模板。编译后运行 `npm start` 使用生产模式，需要同机 HTTPS 反向代理。只将 `dist/` 作为静态站点根目录。

## 数据与权限

默认业务目录为 `server/data`，默认账号和额度目录为 `server/private`。线上建议使用独立的持久化目录。所有账号共用同一间课堂的知识库和辩论存档，具有相同的查看、上传、修改和删除权限。只应给可信的课堂操作者开账号。
