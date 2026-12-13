# 轻聊（QingLiao）

一个功能完整的 PWA 即时通讯应用。可安装到手机桌面，也可打包为 Android APK。

## 📥 下载安装

**Android APK（v1.0.9）**：[点此下载](https://github.com/qwqw12314/qingliao/raw/main/qingliao-v1.0.9.apk)

安装后需允许「安装未知应用」。APK 内绑定的是部署服务器地址；若服务器地址变更需重新打包。

## 功能

- 账号注册 / 登录（密码 scrypt 加盐哈希 + token 认证）
- 好友系统、一对一私聊、群聊（建群 / 邀请 / 退出）
- 文字、表情、语音消息、图片、文件收发
- 朋友圈：发动态（文字+图片）、点赞、评论
- 转账、红包（拼手气 / 均分）、收款码与扫码付款
- 支付密码（6 位，加密存储，转账/红包/扫码时验证）
- 管理员后台：给任意用户发放/扣减余额
- 一对一语音 / 视频通话（WebRTC，含 STUN/TURN）
- AI 助手：接入 OpenAI 兼容 API，支持连续对话
- 服务器在线状态、公告推送、应用内版本更新与自动安装
- 微信风格界面 + 可选「液态玻璃」外观（彩虹折射 / 流动高光）

## 技术栈

- **后端**：Node.js 24（原生 `node:sqlite` + http + ws），唯一依赖 `ws`
- **前端**：原生 HTML / CSS / JS，PWA（manifest + service worker）
- **Android APK**：原生 WebView 壳，用 aapt2 + dx + jarsigner 手动构建（见 `apk/build.sh`）

## 本地运行

```bash
npm install
node server.js
```

访问 http://127.0.0.1:3210

## 配置

- `config.json`：版本号、公告、管理员用户名、新人余额
- `ai-config.json`（**不入库**）：AI 接口的 url / key / model

## 安全说明

- 密码、支付密码均使用 scrypt 加盐哈希，不存明文
- 签名密钥、API Key、数据库等敏感文件均已加入 `.gitignore`，请勿提交

## 许可

MIT
