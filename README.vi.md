<p align="center"><a href="README.md">English</a> · <b>Tiếng Việt</b></p>

# Outis

**Trình duyệt đa profile gọn nhẹ cho automation và AI agent.**
Mỗi profile là một danh tính trình duyệt tách biệt, có proxy riêng, kho xác thực mã hoá, workflow ghi một lần chạy
mãi, và MCP server để agent như Claude điều khiển Chrome thật mà không bị nhận là bot.

[Nhật ký kỹ thuật (tiếng Anh)](docs/engineering-notes.md) · [Thiết kế credentials (tiếng Anh)](docs/credentials.md) ·
[Đóng góp](CONTRIBUTING.md) · [Bảo mật](SECURITY.md)

<p align="center">
  <a href="docs/media/outis-intro-vi.mp4"><img src="docs/media/outis-intro-vi.jpg" width="820" alt="Xem video giới thiệu Outis: năm tài khoản chạy cùng một workflow"></a><br>
  <sub>Xem video giới thiệu (2:16): trình duyệt riêng, năm tài khoản cùng lúc, đăng nhập bằng kho mật khẩu, đăng bài lên năm trang</sub>
</p>

> **Trạng thái: 1.0.** Outis chạy trên macOS, Windows và Linux. macOS được dùng hằng ngày và đã kiểm tra từ đầu
> đến cuối với trình duyệt thật; CI chạy toàn bộ unit test trên cả ba hệ điều hành và các bộ e2e với trình duyệt thật
> trên Windows và Linux. App macOS không được ký và không notarize, và sẽ giữ nguyên như vậy (dự án không có Apple
> Developer ID), nên lần đầu mở bạn tự cho phép nó (xem [App desktop](#app-desktop)); bộ cài Windows chưa có chữ ký cho
> tới khi có chứng chỉ ký code. Version theo [Semantic Versioning](https://semver.org/): thay đổi API
> không tương thích thì tăng số major.

## Tính năng

- **Profile tách biệt.** Mỗi profile một process Chrome với thư mục dữ liệu, cookie, múi giờ, ngôn ngữ và proxy riêng.
  Nhân bản bằng clone copy-on-write (APFS), đóng lại thì nén còn vài trăm KB.
- **Engine đã patch, tự tải về.** Lần mở đầu tiên Outis tải một bản
  [fingerprint-chromium](https://github.com/adryfish/fingerprint-chromium) đã ghim sẵn (khoảng 140 MB, có kiểm sha256)
  vào thư mục dữ liệu. Đây là engine mặc định, nên mỗi profile có seed fingerprint thiết bị riêng.
- **Dùng trình duyệt của bạn.** Profile cũng có thể chạy trên một trình duyệt nhân Chromium khác do bạn tự cài (ví dụ
  CloakBrowser): khai báo file chạy và flag của nó ở mục Loại trình duyệt, chọn nó khi tạo profile, Outis sẽ mở nó với proxy của
  profile và điều khiển như mọi profile khác. Outis không cài, không cập nhật và không bảo đảm cho engine đó (xem
  [Engine ngoài](#engine-ngoài)).
- **Profile tạm.** Danh tính dùng một lần cho việc vặt: dữ liệu sạch, cỡ cửa sổ và seed fingerprint ngẫu nhiên, đóng là
  xoá.
- **Proxy theo profile.** Forwarder viết bằng Rust cấp cho mỗi profile một cổng SOCKS5 cục bộ, nối tiếp tới upstream
  SOCKS5 hoặc HTTP có auth. Luôn fail closed và để proxy phân giải DNS; cùng chính sách WebRTC của launcher, đo thật
  không thấy rò WebRTC hay DNS. Proxy nằm trong kho dùng chung, mật khẩu chỉ ghi vào chứ không đọc ra được.
- **Ít dấu vết automation.** Client CDP tối thiểu không bao giờ gọi `Runtime.enable`, giữ `navigator.webdriver === false`,
  gửi sự kiện chuột và phím thật qua `Input.*` (`isTrusted = true`) với nhịp giống người: quỹ đạo Bezier tính thời gian
  theo định luật Fitts, nhịp gõ lognormal, cuộn bằng bánh xe.
- **MCP server cho AI agent.** 33 tool `outis_*`: snapshot accessibility có `[ref=N]`, bộ đọc Markdown cho trang dài,
  chụp ảnh, bấm, gõ, iframe (kể cả khác site), tab, đính file, kéo thả.
- **Ghi một lần, chạy mãi.** Workflow ghi phần tử theo `{ role, name, nth }` thay vì selector dễ gãy, phát lại không
  cần gọi mô hình. 42 op, có điều kiện, vòng lặp, đọc CSV/Excel và gọi HTTP đi qua đúng proxy của profile.
- **Kho xác thực có TOTP.** Mã hoá envelope, khoá nằm trong keystore của hệ điều hành hoặc sau mật khẩu kho. Agent gõ
  `secret="facebook.password"` mà không bao giờ thấy giá trị; bí mật chỉ được gõ trên origin cho phép, và
  `ensureLogin` tự đăng nhập lại khi hết phiên.
- **Local API và giao diện.** API HTTP có token trên `127.0.0.1`, giao diện launcher cập nhật trực tiếp (SSE) bằng
  tiếng Việt và tiếng Anh, cùng vỏ desktop Tauri cho macOS, Windows và Linux.
- **Ít phụ thuộc.** Launcher, forwarder và Local API chỉ dùng thư viện chuẩn của Node.js và Rust; chỉ MCP server cần
  `@modelcontextprotocol/server` và `zod`.

## Cách hoạt động

```text
 AI agent / MCP client ─stdio─▶ mcp.mjs ──HTTP──▶ api.mjs (Local API, 127.0.0.1:7777) ◀── giao diện / app desktop
                                   │                 │
                                   │ CDP             ├─ launcher.mjs ── Chrome (mỗi profile một process)
                                   ▼                 │                     │ SOCKS5 (127.0.0.1)
                              browser.mjs            └─ forwarder (Rust) ──┴──▶ proxy upstream
                              workflow.mjs
```

Local API giữ toàn bộ trạng thái; MCP server chỉ là client mỏng, tự bật một Local API nhúng nếu chưa có cái nào chạy.
Các quyết định kiến trúc và số đo đằng sau nằm ở [docs/engineering-notes.md](docs/engineering-notes.md).

## Yêu cầu

| | |
|---|---|
| Hệ điều hành | macOS 11+, Windows 10/11, Linux (Ubuntu 22.04+ hoặc tương đương) |
| Trình duyệt | Không cần cài: Outis tự tải fingerprint-chromium (hoặc đặt `FP_CHROMIUM_BIN` trỏ tới bản tự build). Chưa có engine thì không mở được profile |
| Mạng ở lần mở đầu | Khoảng 140 MB từ `github.com` để tải fingerprint-chromium (bỏ qua bằng `OUTIS_FP_AUTO_INSTALL=0`) |
| tar | Có sẵn trên macOS và Windows 10+; Linux dùng `tar` nào cũng được. `zstd` không bắt buộc (nén profile nhàn rỗi nhỏ hơn) |
| Node.js | 22 trở lên |
| Rust | toolchain stable, để build proxy forwarder (và app desktop) |

## Bắt đầu nhanh

```bash
git clone https://github.com/zack-the-worker/outis.git
cd outis
npm install
npm run ui:build
(cd forwarder && cargo build --release)
```

Trên Windows, chạy các lệnh này trong Git Bash, hoặc thay dòng cuối bằng `cd forwarder; cargo build --release; cd ..`
trong PowerShell.

Bật Local API kèm giao diện web rồi mở <http://127.0.0.1:7777/>:

```bash
npm run ui
```

Lần chạy đầu, server ghi một token ngẫu nhiên vào `.api-token` (quyền 600) và bắt đầu tải fingerprint-chromium vào
`engines/` ở chế độ nền; banner phía trên danh sách profile cho thấy tiến độ. Tải xong thì mới mở được profile. Dùng
token để gọi API trực tiếp:

```bash
curl -s -H "Authorization: Bearer $(cat .api-token)" http://127.0.0.1:7777/profiles
```

```bash
curl -s -X POST -H "Authorization: Bearer $(cat .api-token)" http://127.0.0.1:7777/profiles/p1/start
```

`start` trả endpoint CDP của profile trong `session.wsUrl`, nên Playwright hay Puppeteer cũng nối vào được (lưu ý các
thư viện đó thường bật `Runtime`, thứ mà trang web phát hiện được).

### Dùng với ứng dụng AI (MCP)

Nhanh nhất là nút **MCP & Skill** ở chân sidebar của launcher, nằm trên phần chọn theme. Với mỗi ứng dụng bạn chọn,
nút này ghi mục `outis` vào file cấu hình MCP của ứng dụng (mọi mục khác giữ nguyên) và chép
[skill Outis](.agents/skills/outis/SKILL.md) vào thư mục skill cấp user của ứng dụng đó. Skill được đóng gói sẵn trong
app nên không cần clone repo:

| Ứng dụng | File cấu hình MCP được ghi | Thư mục skill được ghi |
|---|---|---|
| Claude Desktop | `claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/`) | không có: bấm **Tải skill (.zip)** rồi tải lên ở mục Skills trong Settings của Claude |
| Claude Code | `~/.claude.json` (phạm vi user) | `~/.claude/skills/outis` |
| Codex (OpenAI / ChatGPT) | `~/.codex/config.toml` (hoặc `CODEX_HOME` nếu có) | `~/.agents/skills/outis` |
| Gemini CLI | `~/.gemini/settings.json` | `~/.gemini/skills/outis` |
| Cursor | `~/.cursor/mcp.json` | `~/.cursor/skills/outis` |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` | `~/.codeium/windsurf/skills/outis` |
| VS Code (Copilot) | `mcp.json` trong thư mục user của VS Code | `~/.copilot/skills/outis` |
| LM Studio | `~/.lmstudio/mcp.json` | không có (chưa hỗ trợ skill) |

Skill được chép ra (không phải symlink) nên app có dời chỗ vẫn dùng được; sau khi cập nhật Outis, dòng của ứng dụng hiện
**Cần cập nhật** cho tới khi bạn bấm Cập nhật. Gỡ sẽ xoá mục MCP và bản chép skill (nếu ở đó là symlink thì chỉ gỡ link,
giữ nguyên thư mục đích). Ứng dụng khác (Cline, Zed, Orca...) thì nút sao chép một prompt để dán vào khung chat của
ứng dụng đó: prompt đưa sẵn lệnh, tham số, biến môi trường và thư mục skill đóng gói kèm app, nhờ chính AI trong ứng
dụng thêm `outis` vào cấu hình MCP của nó (giữ nguyên các mục khác) và cài skill nếu ứng dụng hỗ trợ. Bản thân ứng dụng ChatGPT chỉ nối MCP
server từ xa qua HTTPS, nên dùng Outis với ChatGPT qua Codex. File cấu hình không phải JSON thuần (ví dụ có comment) thì
không bao giờ bị ghi đè: nút báo lại, đưa đoạn cấu hình để dán tay và vẫn cho **Cài skill** riêng. Cài xong thì khởi động lại ứng dụng AI. Mục được
ghi không chứa token, chỉ có `OUTIS_DATA_DIR`; MCP server đọc `.api-token` ở đó và tìm Local API đang chạy qua file
`.api-port` mà `src/api/api.mjs` ghi lúc khởi động.

Làm tay, với Claude Code:

```bash
claude mcp add outis -- node /duong/dan/tuyet/doi/outis/mcp.mjs
```

Client MCP khác: `command: "node"`, `args: ["/duong/dan/tuyet/doi/outis/mcp.mjs"]`. Server đọc token từ `.api-token`
hoặc `OUTIS_API_TOKEN`; tìm Local API theo thứ tự `OUTIS_API_URL`, `PORT`, cổng trong `.api-port`, rồi `7777`. Tool nào
nhận `profile` cũng cho bỏ trống: khi đó dùng profile tạm của phiên MCP, mở khi cần.

[Skill Outis](.agents/skills/outis/SKILL.md) dạy mô hình dùng các tool cho đúng. Skill theo định dạng mở Agent Skills
(một `SKILL.md` kèm tài liệu tham khảo), nên agent nào nạp được skill cũng dùng được. Nếu đã clone repo, bạn có thể
symlink `.agents/skills/outis` vào thư mục skill mà agent đọc thay cho nút (nút coi symlink còn khớp là đã cài). Với Claude Code:

```bash
ln -s "$(pwd)/.agents/skills/outis" ~/.claude/skills/outis
```

### App desktop

Vỏ Tauri đóng gói sẵn Node và forwarder, lưu dữ liệu ở thư mục dữ liệu app của hệ điều hành
(`~/Library/Application Support/io.github.zack-the-worker.outis`, `%APPDATA%\io.github.zack-the-worker.outis`, `~/.local/share/io.github.zack-the-worker.outis`).
Dựng trên đúng hệ điều hành cần ra bản; các bước ở [desktop/README.md](desktop/README.md):

```bash
npm run desktop:prepare && npm run desktop:build
```

Bộ cài dựng sẵn có ở trang [Releases](https://github.com/zack-the-worker/outis/releases). Mỗi lần merge vào `main`
mà nâng version trong `package.json` sẽ chạy `.github/workflows/release.yml`: chạy test, dựng `.dmg` (macOS arm64), `.msi` và
`.exe` cài đặt (Windows x64), `.deb`, `.rpm` và `.AppImage` (Linux x64), rồi công bố release `v<version>` kèm
`SHA256SUMS`, lấy ghi chú từ `CHANGELOG.md`. Version đang chạy hiện cạnh tên app ở thanh bên và ở `GET /version`.

**Mở app macOS lần đầu.** App không được ký bằng Apple Developer ID và không notarize, nên Gatekeeper chặn lần mở đầu
tiên. Kiểm tra file `.dmg` trước: `shasum -a 256 <file>.dmg` phải in ra đúng mã băm ở dòng của nó trong `SHA256SUMS`.
Sau đó kéo Outis vào Applications và mở một lần; sau đó vào **Cài đặt hệ thống →
Quyền riêng tư & Bảo mật** và bấm **Vẫn mở** cạnh thông báo về Outis. Nếu macOS lại báo app "đã bị hỏng và không thể mở",
hãy gỡ cờ quarantine mà trình duyệt gắn vào app rồi mở lại:

```bash
xattr -dr com.apple.quarantine /Applications/Outis.app
```

## Cấu hình

Cấu hình profile (`proxy` hoặc `proxyId`, `timezone`, `locale`, các thiết lập thiết bị `fp*`, `compress`, `reopenLast`,
`headless`) đặt qua giao diện hoặc API và lưu trong `profiles.json`. `timezone` và `locale` nhận `auto` để khớp theo IP
thoát của proxy. `reopenLast` (mặc định `true`) mở profile thẳng vào trang web cuối cùng nó đã mở thay vì một tab
trống; tắt đi thì URL đã nhớ cũng bị xoá.

`headless` (mặc định `false`) mở profile không có cửa sổ, điều khiển qua MCP hoặc Local API; có thể ghi đè cho riêng
một lần mở (`POST /profiles/:id/start {"headless": true}`, hoặc tham số `headless` của `outis_start_profile`).
Chromium headless vốn tự để lộ qua màn hình 800x600. Outis truyền màn hình thật của máy (`--screen-info`, đọc từ macOS;
nền tảng khác dùng 1920x1080). Đã đo trên macOS: User-Agent, client hints, WebGL, plugin, quyền và visitor ID của
Fingerprint.com khi chạy headless đều giống lúc có cửa sổ.
Một lần chạy headless gặp checkpoint, captcha hay 2FA có thể chuyển cho người làm tiếp: **Mở có cửa sổ** trong menu
của profile, `POST /profiles/:id/start {"headless": false, "reopen": true}`, hoặc tham số `reopen` của
`outis_start_profile` sẽ đóng profile rồi mở lại có cửa sổ, đúng trang vừa mở gần nhất. Cookie và phiên đăng nhập được giữ;
các tab khác và chữ đã gõ mà chưa gửi thì mất. Profile tạm không mở lại được, vì đóng là xoá.

Profile chạy fingerprint-chromium, trừ khi nó chỉ định một engine ngoài (`engine`, chọn lúc tạo và không đổi được về
sau; xem [Engine ngoài](#engine-ngoài)). Dữ liệu nằm ở `profiles/<engine>/<tên>`. Trên fingerprint-chromium, thiết bị
mà website nhìn thấy đến từ các thiết lập sau (mục Nâng cao trong form profile):

| Thiết lập | Cờ của engine | Khi để trống |
|---|---|---|
| `fpPlatform` (`macos`, `windows`, `linux`) | `--fingerprint-platform` | hệ điều hành của máy |
| `fpSeed` | `--fingerprint` | suy từ tên profile |
| `fpPlatformVersion` (`"15.2.0"`) | `--fingerprint-platform-version` | seed chọn |
| `fpCpuCores` (1-128) | `--fingerprint-hardware-concurrency` | seed chọn |
| `fpBrand` (`Chrome`, `Edge`) | `--fingerprint-brand` | `Chrome` |
| `fpKeepReal` (`["audio", "gpu"]`) | `--disable-spoofing` | giả lập cả hai |

RAM (`navigator.deviceMemory`) và đời GPU không có cờ riêng: seed chọn. Thiết lập mô tả một thiết bị không thể có
bị từ chối khi lưu và khi mở: GPU thật đi kèm hệ điều hành khác, hoặc phiên bản mà hệ điều hành đó không bao giờ báo
hoặc Chrome 148 không chạy được (macOS nhảy từ 15 lên 26 và tối thiểu là 12, Windows báo dạng `<major>.0.0` và tối
thiểu là 10). Thiết lập vẫn chạy nhưng dễ bị phát hiện (hệ điều hành khác
với máy, múi giờ hay ngôn ngữ cố định khi có proxy) được trả về trong `fpWarnings` và hiện trong ngăn chi tiết profile.
Đổi thiết bị của một profile đã có dữ liệu thì app hỏi lại trước, vì website biết các tài khoản đã đăng nhập sẽ thấy
chúng chuyển sang thiết bị khác; "Tạo lại vân tay" mặc định xoá dữ liệu cũng vì lý do đó. Engine còn nhận brand Opera, Vivaldi, Chromium
và phiên bản brand, nhưng khi đó User-Agent mâu thuẫn với client hints, nên Outis không đưa vào. Nút "Tạo lại vân tay"
trong ngăn chi tiết profile (`POST /profiles/:id/reset-fingerprint {"clearData": true|false}`) cho một profile đang
đóng seed mới và xoá các thiết lập `fp*` còn lại; có `clearData` thì xoá luôn cookie, phiên đăng nhập và lịch sử. Seed
mới luôn rơi vào nhóm RAM khác, vì visitor ID của Fingerprint.com chạy theo đúng giá trị đó. Bản được ghim là 148 trên macOS (bản macOS cuối cùng dự án phát hành) và
150 trên Linux/Windows x86_64; nền tảng khác phải đặt `FP_CHROMIUM_BIN` thì profile mới mở được.

| Biến | Mặc định | Tác dụng |
|---|---|---|
| `PORT` | `7777` | Cổng Local API |
| `OUTIS_DATA_DIR` | gốc repo | Nơi chứa profile, các kho và token |
| `OUTIS_API_URL`, `OUTIS_API_TOKEN` | — | Chỗ MCP server tìm Local API (mặc định: cổng trong `.api-port`, không có thì `7777`) |
| `OUTIS_MAX_PROFILES` | `8` | Trần cứng số profile chạy cùng lúc |
| `OUTIS_PROFILE_RAM_MB` | `1024` | RAM ước cho mỗi profile khi xét có cho mở thêm không |
| `OUTIS_LAUNCH_GAP_MS` | `1200` | Khoảng cách tối thiểu giữa hai lần mở Chrome |
| `OUTIS_MAX_CONNS` | `256` | Trần kết nối đồng thời của forwarder |
| `OUTIS_VAULT_KEY` | — | Khoá kho 32 byte hex (thay cho mật khẩu kho) |
| `OUTIS_LOGIN_MAX_PER_DAY` | `2` | Số lần tự đăng nhập lại mỗi ngày cho một gán credential |
| `OUTIS_HTTP_LOCAL` | tắt | Cho op `http` của workflow gọi địa chỉ loopback |
| `OUTIS_TYPO_RATE` | `0` | Xác suất gõ sai rồi sửa trên mỗi phím |
| `FP_CHROMIUM_BIN` | — | Đường dẫn binary [fingerprint-chromium](https://github.com/adryfish/fingerprint-chromium) của riêng bạn; đặt biến này thì không tải gì cả |
| `OUTIS_FP_AUTO_INSTALL` | bật | `0` để không tự tải ở lần mở đầu; banner khi đó có nút Tải về |

### Engine ngoài

Outis có thể mở một trình duyệt nhân Chromium do **bạn** tự tải và cài, ví dụ CloakBrowser. Outis không chịu trách nhiệm
gì về nó: không tải, không cập nhật, không kiểm tra, không lo license, và không bảo đảm fingerprint hay khả năng chống lộ
của nó. License của nó do bạn tự tuân theo. Form **Thêm loại trình duyệt** có sẵn link tới repo
[CloakBrowser](https://github.com/CloakHQ/CloakBrowser) và [ShardBrowser](https://github.com/ProxyShard/ShardBrowser).
Khai báo nó ở mục **Loại trình duyệt** trên UI hoặc bằng `POST /engines`:

```json
{
  "id": "cloak",
  "label": "CloakBrowser",
  "bin": "/Applications/CloakBrowser.app/Contents/MacOS/CloakBrowser",
  "args": ["--fingerprint={seed}", "--fingerprint-platform={platform}", "--timezone={timezone}"],
  "platforms": ["macos", "windows"]
}
```

Bản ghi được lưu trong `<data>/engines.json`. `bin` là đường dẫn tuyệt đối tới file chạy (trong một `.app` của macOS là
file nằm dưới `Contents/MacOS`). `args` là các flag có placeholder nhận thiết lập của từng profile: `{seed}` (`fpSeed`),
`{platform}` (`fpPlatform`), `{platformVersion}`, `{cpuCores}`, `{timezone}`, `{locale}`; flag nào có placeholder không có
giá trị thì bị bỏ. Tên flag ở trên chỉ là ví dụ: hãy dùng đúng flag mà engine của bạn mô tả. Profile trên engine này chỉ
đặt được các trường `fp*` mà flag có placeholder, và chỉ các hệ điều hành được liệt kê. Outis luôn tự đặt thư mục dữ liệu,
proxy, chính sách WebRTC và cổng remote debugging, nên các flag đó bị từ chối; các flag khiến Chromium chạy thêm một
chương trình khác (`--renderer-cmd-prefix`, `--gpu-launcher`, `--browser-subprocess-path`...) cũng bị từ chối. Không có trường cho biến môi trường: giữ
license key trong thiết lập riêng của engine, đừng bao giờ ghi vào `args`, vì mọi chương trình trên máy đều đọc được.
Hãy đọc license của engine trước khi cho Outis dùng nó: license của CloakBrowser, chẳng hạn, hạn chế việc giao quyền
điều khiển trình duyệt cho bên thứ ba, điều này quan trọng nếu Local API hoặc MCP server có người khác ngoài bạn truy cập được.
Không gỡ được engine khi còn profile chạy trên nó, profile cũng không chuyển sang engine khác được; bản nhân bản chạy
trên engine của profile gốc. Chế độ headless, việc chuyển khoá cookie và các kiểm tra thiết bị được làm cho
fingerprint-chromium, có thể không chạy giống vậy trên engine khác.

## Local API

Mọi request cần `Authorization: Bearer <token>`, header Host là `127.0.0.1`/`localhost` và body JSON; server không trả
header CORS nào. Danh sách route đầy đủ kèm tham số nằm ở đầu [`src/api/api.mjs`](src/api/api.mjs) và trong
[`.agents/skills/outis/references/local-api.md`](.agents/skills/outis/references/local-api.md).

| Nhóm | Route |
|---|---|
| Profile | `GET/POST /profiles`, `GET/PATCH/DELETE /profiles/:id`, `POST /profiles/:id/{start,stop,netcheck,freeze,unfreeze,reset-fingerprint}`, `GET /profiles/:id/downloads` |
| Profile tạm | `POST /temp-profiles` |
| Engine | `GET/POST /engines`, `PATCH/DELETE /engines/:id`, `POST /engines/fingerprint-chromium/install` (tiến độ và thay đổi đến qua sự kiện `engines` trên `/events`) |
| Trạng thái trực tiếp | `GET /events` (Server-Sent Events) |
| Phiên bản | `GET /version` (`{ version }` của app đang chạy) |
| Proxy | `GET/POST /proxies`, `GET/PATCH/DELETE /proxies/:id`, `POST /proxies/:id/test` |
| Workflow | `GET /workflows`, `GET/PUT/DELETE /workflows/:name`, `POST /profiles/:id/workflows/:name/run` |
| Kho xác thực | `GET /vault`, `POST /vault/{setup,unlock,lock,password,remove-password,mode,autolock,export,import}` |
| Credential | `GET/POST /credentials`, `GET/PATCH/DELETE /credentials/:id`, `GET /credentials/:id/totp`, `POST /credentials/:id/reveal`, các route trạng thái gán, `POST /totp/preview` |
| Cài MCP & skill | `GET /mcp-clients`, `POST /mcp-clients/:id/{install,skill}`, `GET /mcp-clients/:id/skill-zip`, `DELETE /mcp-clients/:id` |

## Tool MCP

| Tool | Việc |
|---|---|
| `outis_list_profiles`, `outis_start_profile`, `outis_stop_profile` | Liệt kê, mở, đóng profile (bỏ trống `profile` = profile tạm, có thể chạy trên một `engine` ngoài) |
| `outis_navigate` | Mở URL http/https, trả về snapshot |
| `outis_snapshot` | Cây accessibility có `[ref=N]`, dùng khi cần thao tác |
| `outis_read_page` | Markdown sạch của phần nội dung chính, có phân trang, dùng khi cần đọc |
| `outis_screenshot` | Chụp khung nhìn, cả trang hoặc một phần tử, dạng JPEG nhỏ |
| `outis_click`, `outis_type`, `outis_press_key` | Bấm theo ref hoặc toạ độ x/y, gõ (có `secret` cho giá trị trong kho và `param` khi ghi), nhấn phím hoặc tổ hợp phím có modifier |
| `outis_mouse` | Nhấn, di chuyển, nhả chuột theo toạ độ khung nhìn (thanh trượt, vẽ trên canvas) |
| `outis_scroll`, `outis_hover`, `outis_drag` | Cuộn bằng bánh xe, rê chuột, kéo thả bằng sự kiện chuột thật |
| `outis_select`, `outis_check`, `outis_upload` | Dropdown, checkbox, ô chọn file |
| `outis_run_script` | Chạy một biểu thức JS trong trang, để đọc thứ cây accessibility không phơi ra |
| `outis_go_back`, `outis_tabs`, `outis_wait` | Quay lại; tab (chọn hoặc chờ popup theo URL); chờ theo thời gian, chờ chữ hiện ra hay biến mất, chờ URL đổi |
| `outis_network` | Liệt kê response XHR/fetch của trang và đọc body JSON |
| `outis_downloads` | Liệt kê file profile đã tải về, có thể chờ tải xong |
| `outis_credential_status` | Báo trạng thái đăng nhập mà agent nhìn thấy cho một credential |
| `outis_record_start`, `outis_record_save`, `outis_record_cancel` | Ghi một việc một lần thành workflow có tham số |
| `outis_workflow_list`, `outis_workflow_show`, `outis_workflow_run` | Tìm và phát lại workflow đã lưu |
| `outis_workflow_save`, `outis_workflow_delete`, `outis_workflow_ops` | Viết workflow tay; bảng tra đủ 42 op |

Nội dung trang là dữ liệu không tin được. Mô tả tool có nhắc mô hình điều đó nhưng đó không phải rào chắn: chỉ cho agent
dùng profile không chứa tài khoản quan trọng.

Tab của profile không bao giờ cho agent xem chính Local API của Outis, vì trang UI chứa token của API. `outis_navigate`
từ chối địa chỉ của API (mọi host loopback trên cổng của API), và mọi tool đọc hay thao tác trên trang, kể cả các bước
workflow, đều từ chối một tab bị trang web chuyển hướng tới đó; agent chỉ có thể quay lại, mở trang khác hoặc đóng tab.
Các site trên cổng localhost khác vẫn dùng bình thường.

## Workflow

Workflow là một danh sách bước JSON lưu ở `workflows/<tên>.json`. Phần tử đã ghi được tìm lại theo vai trò, tên hiển
thị và vị trí, khớp lỏng dần, và dừng thay vì đoán khi khớp nhiều hơn một phần tử. `{{tham_số}}` được thay lúc chạy,
`{{out.tên}}` dùng lại giá trị đã lấy, `{{cred.dịch_vụ.trường}}` gõ bí mật trong kho. Lần chạy dừng ở bước hỏng đầu
tiên và trả về số bước, lời lỗi, dữ liệu đã lấy được và snapshot trang. `workflows/api-fill-form.json` là ví dụ chạy
trên cửa hàng giả cục bộ (`npm run shop`).

File do workflow tạo ra luôn nằm trong thư mục dữ liệu và chỉ được đặt bằng tên file trần: `writeData` ghi
CSV/TSV/XLSX/JSON/JSONL/TXT vào `exports/` (ô CSV nào có thể thành công thức đều bị vô hiệu hoá), còn file trình duyệt
tải về và `http` có `saveTo` nằm trong thư mục tải về của profile (`downloads/<id>/`, hoặc bên trong thư mục của
profile tạm để bị xoá cùng nó). `waitDownload` và `waitResponse` chờ một file mới hoặc một response XHR/fetch mới rồi
đưa đường dẫn hay body JSON của nó cho các bước sau.

## Credentials

Tài khoản (username, mật khẩu, secret TOTP, trường tuỳ chỉnh như API key) được lưu mã hoá và gán nhiều–nhiều vào
profile. Bí mật chỉ đi vào, không bao giờ đi ra qua API, log hay kết quả workflow; chỉ được gõ trong profile có gán
credential đó và trên đúng origin cho phép. Mỗi lần dùng ghi một dòng audit log, không kèm giá trị. Thiết kế và mô hình
đe doạ ở [docs/credentials.md](docs/credentials.md).

## Giới hạn

- **fingerprint-chromium là engine duy nhất Outis quản lý.** Engine ngoài chạy theo cấu hình của bạn, Outis không kiểm
  thử nó. Đã bỏ Chrome gốc vì nó để lộ thiết bị thật với mọi trang. Profile tạo từ hồi
  Outis còn cho chọn Chrome gốc có dữ liệu nằm ở `profiles/<tên>`; fingerprint-chromium không đọc thư mục đó, nên
  profile mở ra không có cookie hay phiên đăng nhập; thư mục cũ vẫn để nguyên trên đĩa, bạn tự xoá.
- **Một máy chỉ cho ra vài visitor ID.** Đã đo trên macOS với fingerprint-chromium 148: visitor ID của Fingerprint.com
  chạy theo `deviceMemory` mà seed chọn (8, 16 hoặc 32 GB), không theo những gì khác seed đổi (số nhân CPU, tên GPU
  WebGL, phiên bản OS, audio), cũng không theo IP, múi giờ hay ngôn ngữ. Vì vậy các profile trên cùng một máy Mac chỉ
  rơi vào khoảng ba visitor ID, dù dùng proxy nào. Nhiễu canvas đã bị tắt, vì nó làm `measureText()` của canvas trả độ
  rộng gần 0, điều không trình duyệt thật nào làm. Bản Linux và Windows chạy trong CI nhưng chưa đo fingerprint, và
  không có kế hoạch đo thêm fingerprint.
- App macOS không được ký, không notarize và sẽ không làm việc đó: bạn tự cho phép nó một lần (xem
  [App desktop](#app-desktop)). Bộ cài Windows chưa có chữ ký cho tới khi có chứng chỉ ký code, nên SmartScreen cảnh báo
  ở lần mở đầu. Bản macOS chỉ có Apple Silicon; chưa tự cập nhật.
- Khác biệt giữa các hệ điều hành: **Đóng băng** cần SIGSTOP nên chỉ có trên macOS và Linux (nút bị ẩn trên Windows).
  Trên Windows danh sách process cho RAM nhưng không có % CPU. Trên Linux không có Secret
  Service (GNOME Keyring, KWallet), Chrome mã hoá cookie bằng khoá cố định; xem [docs/credentials.md](docs/credentials.md).
- Mỗi thư mục dữ liệu chỉ một server Local API: server thứ hai trên cùng `OUTIS_DATA_DIR` sẽ từ chối khởi động.
- Cổng CDP và cổng SOCKS5 cục bộ của forwarder không có auth: process nào chạy dưới cùng user cũng nối vào được trong
  lúc profile mở.
- Lớp humanize qua được các site kiểm tra bot đã đo, nhưng chưa chứng minh qua được bộ phân loại hành vi chấm theo phiên.

Danh sách đầy đủ các việc còn treo ở cuối [docs/engineering-notes.md](docs/engineering-notes.md).

## Sử dụng có trách nhiệm

Outis làm ra để kiểm thử site của chính bạn, tự động hoá tài khoản của chính bạn, nghiên cứu và bảo vệ riêng tư. Nhiều
nền tảng cấm nhiều tài khoản, truy cập tự động hoặc lách hệ thống chống gian lận trong điều khoản dịch vụ; bạn tự chịu
trách nhiệm tuân thủ chúng và pháp luật. Đừng dùng Outis cho gian lận, spam, dò mật khẩu hay truy cập trái phép.

## Phát triển

```bash
npm test                # toàn bộ unit test, không cần trình duyệt (test forwarder cần bản release đã build)
npm run test:coverage   # cùng bộ test đó, kèm ngưỡng coverage mà CI áp dụng
npm run dev             # Local API + giao diện, tự khởi động lại khi sửa *.mjs
npm run secrets         # quét secret bằng Betterleaks trên toàn bộ lịch sử git, giống CI
npm run hooks:install   # chạy một lần mỗi bản clone: hook pre-commit chặn commit lộ secret
npm run release:bump -- 1.1.0  # đặt version mới ở mọi nơi; merge vào main sẽ công bố release
```

Bộ test e2e lái Chrome thật trên cửa hàng giả cục bộ: bật `npm run shop` rồi chạy `npm run e2e:workflow`,
`npm run e2e:ops`, `npm run e2e:login` hoặc `npm run e2e:tools` (các tool MCP từ đầu đến cuối; các script `e2e:*` cần
shell POSIX, trên Windows dùng Git Bash). Test không bao giờ chạm dữ liệu thật; chúng chạy với `OUTIS_DATA_DIR` trỏ
vào thư mục tạm. CI chạy các bộ ops, workflow, login và tools trên Linux và Windows, sau khi
`node scripts/install-engine.mjs` cài engine đã ghim vào thư mục dữ liệu.

Cấu trúc thư mục:

Cấu trúc thư mục: mỗi tính năng một thư mục trong `src/`. Thư mục tính năng chứa logic, các route Local API
(`routes.mjs`), các tool MCP (`tools.mjs`) và test nằm cạnh từng file; `src/api/` và `src/mcp/` chỉ ráp chúng lại.

| Đường dẫn | |
|---|---|
| `src/profile/` | Vòng đời profile: `launcher.mjs` mở và đóng profile; `config.mjs` (profiles.json, `normalizeConf`), `storage.mjs` (tạo, xoá, nén), `temp.mjs`, `forwarder.mjs` (đường proxy, geo), `limits.mjs`, `adopt.mjs` (phục hồi sau crash), `cdp.mjs`, `shrink.mjs`, `lasturl.mjs`, `headless.mjs` |
| `src/engine/` | Tải và kiểm tra fingerprint-chromium; kho engine ngoài (`engines.json`) |
| `src/browser/` | Điều khiển trang qua CDP cho agent: `browser.mjs` cùng các nhóm method `page`, `tabs`, `pointer`, `keyboard`, `dom`, `network`; `humanize.mjs`, `snapshot.mjs`, `reader.mjs` (bộ đọc Markdown) |
| `src/workflow/` | Engine workflow: `workflow.mjs` (chạy lại), `validate.mjs` (bảng op), `match.mjs`, `params.mjs`, `store.mjs`, `recorder.mjs`; các op dữ liệu ở `data.mjs`, `table-read.mjs`, `table-write.mjs`, `httprequest.mjs` |
| `src/credential/` | Kho tài khoản, trạng thái đăng nhập, TOTP |
| `src/proxy/` | Kho proxy, kiểm tra rò rỉ mạng |
| `src/api/` | Local API và server UI (`api.mjs` giữ bảng mọi route) |
| `src/mcp/` | MCP server (`mcp.mjs`, `session.mjs`), cài vào ứng dụng AI (`mcpinstall.mjs`, nút "MCP & Skill") |
| `src/shared/` | Mọi thứ khác nhau giữa macOS, Windows và Linux; mã hoá file nén |
| `forwarder/` | Forwarder SOCKS5 viết bằng Rust |
| `ui/`, `desktop/` | Giao diện launcher (Tailwind CSS v4, các view ở `ui/lib/app/`); vỏ desktop Tauri |
| `e2e/` | Shop demo và các bộ test đầu-cuối |
| `scripts/`, `test/` | Kiểm tra bot-detection và chặn Google bằng tay, dev server; test toàn repo (chỉ tiếng Anh, skill, danh sách test) |

Đọc [CONTRIBUTING.md](CONTRIBUTING.md) trước khi mở pull request.

## Giấy phép

Outis phát hành theo [giấy phép MIT](LICENSE).
