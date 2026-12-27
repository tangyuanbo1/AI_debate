# 新服务器上线指南

适用于一台 Linux 主机、Node.js 24、单个 Node 进程、同机 Nginx 和 HTTPS。示例以 Ubuntu + systemd 为准。宝塔用户也可以使用同样的站点根目录和代理配置。登录账号共用课堂资料，均可读写和删除。请只为可信的教师或操作员创建账号。

## 1. 上线前先停止旧凭证

在可信设备上重置或撤销异常的百炼 API Key，轮换同机使用过的 OCR 等凭证，核对关机前后的调用时间、模型、用量和账单。注意费用可能延迟显示。保留旧机快照与日志，使用全新系统。给本应用单独分配新 Key，按实际使用限制模型与公网出口 IP，并设置预算告警与适用的超额停用规则。

参考 [百炼泄漏排查](https://help.aliyun.com/zh/model-studio/api-key-leak-investigation) 和 [密钥保护](https://help.aliyun.com/zh/model-studio/api-key-leak-prevention)。

## 2. 安装部署包

把 `debate-release.tar.gz` 上传到新机的非网站目录。包内已有编译产物，未包含旧密钥、用户、上传资料、存档和依赖目录。先装好 Node.js 24、npm 和 Nginx。下面的初始化命令适用于新机，在管理员终端运行一次。

```sh
node -v
command -v node
sudo useradd --system --user-group --home-dir /var/lib/debate --shell /usr/sbin/nologin debate
sudo install -d -m 755 /opt/debate
sudo tar -xzf debate-release.tar.gz -C /opt/debate --no-same-owner
cd /opt/debate
sudo npm ci --omit=dev --ignore-scripts --no-audit --no-fund
sudo install -d -m 700 -o debate -g debate /var/lib/debate /var/lib/debate/private /var/lib/debate/data
sudo install -d -m 700 /etc/debate
sudo install -m 600 deploy/debate.env.example /etc/debate/debate.env
sudoedit /etc/debate/debate.env
```

在文件内填写新 `DASHSCOPE_API_KEY`。需要 PDF 转换时再填 `PADDLEOCR_TOKEN`。不要把密钥写入前端、命令行或版本库。后续更新保留此文件以及 /var/lib/debate，避免重置数据。没有归档恢复需求时可直接从空数据开始。

## 3. 创建账号并启动

```sh
cd /opt/debate
sudo -u debate env DEBATE_PRIVATE_DIR=/var/lib/debate/private /usr/bin/node server/dist/account.js add teacher
sudo install -m 644 deploy/debate.service /etc/systemd/system/debate.service
sudo systemctl daemon-reload
sudo systemctl enable --now debate
sudo systemctl status debate
```

如果 Node 不在 /usr/bin/node，先把上面和服务文件中的路径改为实际的系统级 Node 路径。账号工具在交互终端显示一次随机密码。请存入密码管理器。没有默认密码。建号、重置与删除在服务运行期间也可操作。

在 /opt/debate 下沿用同一个账号命令前缀，把最后的 `add teacher` 换为下表参数。

| 参数 | 用途 |
| --- | --- |
| list | 列出账号 |
| reset teacher | 生成新密码并使旧会话失效 |
| delete teacher | 删除账号并使旧会话失效 |
| usage | 查询最近七天按北京时间分组的额度使用记录 |

生产运行时只使用一个 Node 进程。会话、登录尝试计数、并发统计和短期语音缓存保存在进程内，重启需要重新登录。账号和调用额度保存在持久化的 SQLite 文件中，重启不会补回当日额度。备份时先停服务或使用 SQLite 一致性备份。

## 4. 配置 HTTPS 入口

- 为域名配置有效的 TLS 证书，HTTP 跳转到 HTTPS。网站根目录仅用 `/opt/debate/dist`。不要把整个项目或 `server/dist` 设为网站目录。
- 将 [nginx-api.conf](nginx-api.conf) 合并到 HTTPS 站点的 server 块，替换已有同名 location、root 等配置，避免重复。宝塔同样可以使用站点配置编辑器。检查 Nginx 运行用户能读取静态文件。
- 仅对外开放网站需要的 80 和 443，管理入口限制来源。后端固定监听 127.0.0.1。反向代理覆盖转发头，保留流式输出。若有 CDN，应在可信代理层正确还原客户端 IP，避免所有人共用一个登录限速。
- 执行 `sudo nginx -t && sudo systemctl reload nginx`。只在配置验证成功后切换域名。若用宝塔管理 Node 进程，选择编译入口 `server/dist/index.js`、设置与 systemd 模板相同的环境变量及数据路径，并停用重复进程。

## 5. 额度与验收

| 功能 | 每账号每分钟 / 每天 / 并发 | 全站每分钟 / 每天 / 并发 |
| --- | --- | --- |
| 文本模型 | 12 / 120 / 2 | 48 / 500 / 8 |
| 语音合成 | 30 / 300 / 2 | 120 / 1200 / 8 |
| OCR 提交 | 2 / 5 / 1 | 8 / 20 / 4 |

- 配置见 [debate.env.example](debate.env.example)。修改 /etc/debate/debate.env 后执行 `sudo systemctl restart debate`。例如 `TTS_SITE_PER_DAY=0` 停止新的云端语音合成。已缓存的音频仍可播放。
- 按滚动 60 秒和北京时间自然日计算。文字辩论、裁判和自动选人共用文本额度。普通请求预扣 1 次，开启知识库的辩论或裁判请求预扣 3 次，含检索决策和关键词提取。每次文字生成最多请求 2048 个输出 Token。OCR 按提交请求计，状态轮询不计。失败和中断也占预留额度。
- 每句最多 500 个字符，相同账号、文本、语言和音色共享正在合成的请求和最长 10 分钟的音频缓存。缓存总量上限 24 MiB。合成失败或超限时回退到浏览器朗读，浏览器需支持语音合成。
- 登录有效期 8 小时，每账号最多 5 个会话。同一来源 10 分钟内最多 8 次失败尝试。密码使用带随机盐的 scrypt 存储。账号额度是应用内次数限制，费用还取决于输入长度、模型单价和其他调用来源。云端预算和告警仍然需要设置。
- 在无痕窗口确认先出现登录页，登录后验证退出和重新登录。先用少量额度测试一轮文字和语音，运行 `usage` 并对照百炼记录。出现异常先暂停服务并处理相应凭证。

## 恢复旧数据

只从核验过的备份选择性恢复 `debates` 和 `kb` 到 `/var/lib/debate/data/`，供 debate 用户读写。核对每条清单记录对应的正文，避免用不完整的本地副本覆盖完整备份。不要复制旧系统镜像、依赖、可执行脚本、私钥、旧账号数据库或密钥配置。
