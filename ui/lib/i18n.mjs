// Two languages: English and Vietnamese.
//
// The key of the dictionary IS the English sentence, not a code like `profile.create.title`. Two reasons:
//
//   1. The source still shows the real sentence. `t('No proxy saved yet')` says right away what it prints;
//      `t('proxy.empty.title')` sends you to the dictionary, and every wording change has to match in two places.
//   2. A missing translation falls back to English: a correct sentence, only in the wrong language. A missing code-style
//      key would print `proxy.empty.title`, which is plainly broken.
//
// Variables are `{0}`, `{1}`: `t('Created {0}', name)`.
//
// VI below maps each English sentence to its Vietnamese translation.

const VI = {
  // --- Strings that used to be hard-coded ---
  'Open the UI through the Local API itself: run': 'Mở giao diện bằng chính Local API: chạy',
  '{0} open · {1} failed': '{0} mở · {1} hỏng',
  'Through proxy': 'Đi qua proxy',
  '{0} WebRTC candidates. A time zone that differs from the IP is the clearest sign to anti-bot sites, more than using a proxy at all.':
    '{0} candidate WebRTC. Timezone lệch IP là dấu hiệu rõ nhất với site chống bot, hơn cả việc dùng proxy.',
  'e.g. Home A · London': 'ví dụ: Nhà A · London',
  'Delete proxy {0}?': 'Xoá proxy {0}?',
  '{0} is still used by profiles — {1}': '{0} vẫn còn profile dùng — {1}',
  'JBSW Y3DP … or otpauth://totp/…': 'JBSW Y3DP … hoặc otpauth://totp/…',
  'Paste the base32 secret or the whole otpauth:// line (from "Can\'t scan the QR code?" when turning on 2FA).':
    'Dán secret base32 hoặc cả dòng otpauth:// (lấy từ "Không quét được mã QR?" khi bật 2FA).',
  'Deleted proxy {0}': 'Đã xoá proxy {0}',
  // --- fingerprint-chromium download ---
  'Downloading fingerprint-chromium {0}': 'Đang tải fingerprint-chromium {0}',
  '{0} / {1} · Profiles open once it finishes.': '{0} / {1} · Profile mở được khi tải xong.',
  'Installing fingerprint-chromium {0}': 'Đang cài fingerprint-chromium {0}',
  'Unpacking…': 'Đang giải nén…',
  'FP_CHROMIUM_BIN points at the wrong place': 'FP_CHROMIUM_BIN trỏ sai chỗ',
  'Could not download fingerprint-chromium': 'Không tải được fingerprint-chromium',
  'fingerprint-chromium is not installed': 'Chưa có fingerprint-chromium',
  'This engine gives each profile its own device fingerprint. Profiles cannot open without it.':
    'Trình duyệt này đổi fingerprint thiết bị theo từng profile. Chưa có thì không mở được profile.',
  'There is no fingerprint-chromium build for this machine': 'Chưa có bản fingerprint-chromium cho máy này',
  'Profiles cannot open until FP_CHROMIUM_BIN points at your own build.':
    'Không mở được profile cho tới khi đặt FP_CHROMIUM_BIN trỏ tới một bản tự build.',
  'Retry': 'Thử lại',
  'Download': 'Tải về',
  'fingerprint-chromium is installed; profiles can open now':
    'Đã cài xong fingerprint-chromium, giờ đã mở được profile',
  // --- External engines (browsers the user installed) ---
  'Enter the path to the browser executable.': 'Nhập đường dẫn tới file chạy của trình duyệt.',
  'Pick at least one platform.': 'Chọn ít nhất một hệ điều hành.',
  'Enter an engine id.': 'Nhập mã loại trình duyệt.',
  'Runs on {0}, an external engine you installed. Outis launches it but does not vouch for it; the engine cannot change.':
    'Chạy trên {0}, một trình duyệt ngoài do bạn tự cài. Outis chỉ khởi chạy, không bảo đảm cho nó; không đổi được loại trình duyệt.',
  'Downloading': 'Đang tải',
  'No build for this machine': 'Chưa có bản cho máy này',
  'Default engine. Downloaded, pinned and checked by Outis.': 'Loại trình duyệt mặc định. Outis tự tải, ghim phiên bản và kiểm tra.',
  'File not found': 'Không thấy file',
  'No extra flags': 'Không có flag riêng',
  'Platforms: {0}': 'Hệ điều hành: {0}',
  'Remove engine {0}': 'Gỡ loại trình duyệt {0}',
  'Engines': 'Loại trình duyệt',
  'The browsers profiles can run on. Add one you installed yourself to pick it for a profile.':
    'Các trình duyệt mà profile có thể chạy. Thêm trình duyệt bạn tự cài để chọn cho profile.',
  'Add engine': 'Thêm loại trình duyệt',
  'External engines are browsers you install yourself. Outis starts them and drives them like any other profile; updates, licenses and how well each one hides are up to its own project.':
    'Loại trình duyệt ngoài là trình duyệt bạn tự cài. Outis khởi chạy và điều khiển chúng như mọi profile khác; việc cập nhật, license và độ ẩn danh của từng trình duyệt là do dự án của nó lo.',
  'No browser yet? Download one from its project, then point Outis at its executable below.':
    'Chưa có trình duyệt? Tải về từ trang dự án, rồi trỏ Outis tới file chạy của nó ở bên dưới.',
  'Copy link to {0}': 'Chép link tới {0}',
  'No external engines': 'Chưa có loại trình duyệt ngoài',
  'Install a Chromium-based browser such as CloakBrowser yourself, then add its executable here.':
    'Tự cài một trình duyệt nhân Chromium như CloakBrowser, rồi thêm file chạy của nó vào đây.',
  'A Chromium-based browser you installed yourself': 'Một trình duyệt nhân Chromium do bạn tự cài',
  'Engine id': 'Mã loại trình duyệt',
  'Profiles refer to it by this id; it cannot change later': 'Profile dùng mã này để trỏ tới loại trình duyệt; sau này không đổi được',
  'Executable path': 'Đường dẫn file chạy',
  'The full path to the browser program itself, not to a folder.': 'Đường dẫn đầy đủ tới chính chương trình trình duyệt, không phải thư mục.',
  'Flags, one per line': 'Flag, mỗi dòng một flag',
  "Placeholders take each profile's settings: {0}. Never put a license key here: every program on the machine can read the flags.":
    'Placeholder nhận cài đặt của từng profile: {0}. Đừng bao giờ ghi license key ở đây: mọi chương trình trên máy đều đọc được flag.',
  'Platforms it can claim': 'Hệ điều hành nó có thể giả',
  'Could not remove {0}': 'Không gỡ được {0}',
  '{0} profile(s) still run on this engine': 'Còn {0} profile chạy trên loại trình duyệt này',
  'A profile cannot change engine. Delete these profiles first, then remove the engine.':
    'Profile không đổi được loại trình duyệt. Xoá các profile này trước, rồi mới gỡ loại trình duyệt.',
  'Remove engine {0}?': 'Gỡ loại trình duyệt {0}?',
  'Outis forgets it; the browser stays installed on this machine.': 'Outis quên loại trình duyệt này; trình duyệt vẫn còn cài trên máy.',
  'Removed engine {0}': 'Đã gỡ loại trình duyệt {0}',
  '{0} takes no device settings from Outis: the engine picks its own fingerprint.':
    '{0} không nhận cài đặt thiết bị nào từ Outis: trình duyệt tự chọn fingerprint.',
  'Only the settings {0} receives through its flags are shown. Outis does not check what the engine does with them.':
    'Chỉ hiện các cài đặt mà {0} nhận qua flag. Outis không kiểm tra trình duyệt dùng chúng thế nào.',
  '— engine default —': '— mặc định của trình duyệt —',
  'Passed to the engine as {seed}; what it changes is up to the engine.': 'Truyền cho trình duyệt dưới dạng {seed}; nó đổi gì là do trình duyệt.',
  'Engine': 'Loại trình duyệt',
  'fingerprint-chromium (default)': 'fingerprint-chromium (mặc định)',
  '{0} (external, managed by you)': '{0} (trình duyệt ngoài, bạn tự quản lý)',
  'Outis launches this browser but does not install, update or vouch for it. The engine cannot change after the profile is created.':
    'Outis khởi chạy trình duyệt này nhưng không cài, không cập nhật, không bảo đảm cho nó. Tạo profile xong thì không đổi được loại trình duyệt.',
  'The engine cannot change after the profile is created.': 'Tạo profile xong thì không đổi được loại trình duyệt.',
  'A copy runs on the same engine as the profile it copies.': 'Bản sao chạy trên cùng loại trình duyệt với profile gốc.',
  'To run a browser you installed yourself, such as CloakBrowser, add it under Engines first.':
    'Muốn chạy một trình duyệt bạn tự cài, như CloakBrowser, hãy thêm nó ở mục Loại trình duyệt trước.',
  // --- Install MCP & Skill for AI apps ---
  'MCP & Skill': 'MCP & Skill',
  'Let Claude, ChatGPT (Codex), Gemini, Cursor... drive Outis over MCP, with the skill that teaches them how':
    'Cho Claude, ChatGPT (Codex), Gemini, Cursor... điều khiển Outis qua MCP, kèm skill dạy cách dùng',
  'Install MCP & Skill for AI apps': 'Cài MCP & Skill cho ứng dụng AI',
  'Press Install next to the AI app you use, then restart that app. One app is enough to start.':
    'Bấm Cài ở ứng dụng AI bạn đang dùng, rồi khởi động lại ứng dụng đó. Cài cho một ứng dụng là đủ để bắt đầu.',
  'One step left: connect Outis to your AI app': 'Còn một bước: nối Outis với ứng dụng AI của bạn',
  'Found on this computer: {0}. Install MCP & Skill so the AI can open and use your profiles.':
    'Đã thấy trên máy này: {0}. Cài MCP & Skill để AI mở và dùng được các profile của bạn.',
  'Install MCP & Skill so Claude, Codex, Gemini, Cursor or another AI app can open and use your profiles.':
    'Cài MCP & Skill để Claude, Codex, Gemini, Cursor hoặc ứng dụng AI khác mở và dùng được các profile của bạn.',
  'Install MCP & Skill': 'Cài MCP & Skill',
  'The Outis skill is still missing': 'Còn thiếu skill Outis',
  '{0} can reach Outis, but nothing has taught the AI how to use it yet. Install the skill too.':
    '{0} đã nối được với Outis, nhưng AI chưa được dạy cách dùng. Hãy cài thêm skill.',
  'An update for MCP & Skill is available': 'MCP & Skill có bản cần cập nhật',
  'Installed': 'Đã cài',
  'Needs update': 'Cần cập nhật',
  'Not installed': 'Chưa cài',
  'Unreadable': 'Không đọc được',
  'Via prompt': 'Qua prompt',
  'Other apps': 'Ứng dụng khác',
  'This app was not found on this computer': 'Chưa thấy ứng dụng này trên máy',
  'Copy the prompt and paste it into the AI app\'s chat (Cline, Zed, Orca...): its AI adds Outis to its own MCP config and installs the skill if the app supports skills.':
    'Sao chép prompt rồi dán vào khung chat của ứng dụng AI (Cline, Zed, Orca...): AI trong đó sẽ tự thêm Outis vào cấu hình MCP và cài skill nếu ứng dụng hỗ trợ.',
  'Skill: {0}': 'Skill: {0}',
  'skill needs update': 'skill cần cập nhật',
  'no skill yet': 'chưa có skill',
  'Claude Desktop does not read skills from a folder: download the zip and upload it under Skills in Claude\'s Settings.':
    'Claude Desktop không đọc skill từ thư mục: tải file zip rồi tải lên ở mục Skills trong Settings của Claude.',
  'This app does not support skills yet; only MCP is installed.': 'Ứng dụng này chưa hỗ trợ skill, chỉ cài MCP.',
  'Install skill': 'Cài skill',
  'Reinstall skill': 'Cài lại skill',
  'Download skill (.zip)': 'Tải skill (.zip)',
  'Installed the skill for {0}': 'Đã cài skill cho {0}',
  'Installed MCP & Skill for {0}. Restart it to use Outis.': 'Đã cài MCP & Skill cho {0}. Khởi động lại ứng dụng đó để dùng Outis.',
  'Removed MCP & Skill from {0}': 'Đã gỡ MCP & Skill khỏi {0}',
  'Downloaded {0}: upload it under Skills in Claude\'s Settings':
    'Đã tải {0}: tải file này lên ở mục Skills trong Settings của Claude',
  'Copy prompt': 'Sao chép prompt',
  'The file is not plain JSON (it has comments or a syntax error), so Outis will not overwrite it. Copy the config and paste it by hand.':
    'File không phải JSON thuần (có comment hoặc lỗi cú pháp) nên Outis không ghi đè. Sao chép cấu hình rồi dán tay.',
  'Reinstall': 'Cài lại',
  'Update': 'Cập nhật',
  'Install': 'Cài',
  'Remove': 'Gỡ',
  'Copy config': 'Sao chép cấu hình',
  'ChatGPT: use it through Codex (listed above). The ChatGPT app only connects to remote MCP servers over HTTPS and cannot run a local MCP server.':
    'ChatGPT: dùng qua Codex (mục ở trên). Ứng dụng ChatGPT chỉ nối MCP server từ xa qua HTTPS, không chạy được MCP cục bộ.',
  'Outis writes one "outis" entry into the app\'s MCP config file and leaves the others untouched. That file holds no token: the MCP server reads it from the Outis data folder. The skill teaches the AI to use the outis_* tools well; after updating Outis, press Update to copy the new skill.':
    'Outis ghi một mục "outis" vào file cấu hình MCP của ứng dụng và giữ nguyên các mục khác. File đó không chứa token: MCP đọc token trong thư mục dữ liệu của Outis. Skill dạy AI dùng các công cụ outis_* cho đúng; sau khi cập nhật Outis, bấm Cập nhật để chép skill mới.',
  'Command that gets written': 'Lệnh sẽ được ghi',
  'Installed MCP for {0}. Restart it to use Outis.': 'Đã cài MCP cho {0}. Khởi động lại ứng dụng đó để dùng Outis.',
  'Removed MCP from {0}': 'Đã gỡ MCP khỏi {0}',
  // --- Search and paging ---
  'Pagination': 'Phân trang',
  '{0}–{1} of {2}': '{0}–{1} trên {2}',
  'Previous page': 'Trang trước',
  'Next page': 'Trang sau',
  'Page {0}': 'Trang {0}',
  'Nothing matches "{0}"': 'Không có mục nào khớp "{0}"',
  'Try other words, or clear the search to see the whole list.': 'Thử từ khác, hoặc xoá ô tìm để xem lại cả danh sách.',
  'Search sessions…': 'Tìm phiên chạy…',
  'Search workflows…': 'Tìm workflow…',
  'Search proxies…': 'Tìm proxy…',
  'Search credentials…': 'Tìm thông tin xác thực…',
  // --- Temporary profiles ---
  'Temporary profile': 'Profile tạm',
  'Temporary': 'Tạm thời',
  'Open a one-off profile: random fingerprint, not saved, deleted when stopped':
    'Mở một profile dùng một lần: fingerprint ngẫu nhiên, không lưu, dừng là xoá hẳn',
  'A temporary profile has no settings to edit; stopping it deletes it.':
    'Profile tạm không sửa được cấu hình; dừng là xoá hẳn.',
  'Stop and delete': 'Dừng và xoá',
  'not saved': 'không lưu',
  'deleted when stopped': 'xoá khi dừng',
  'Closed and deleted temporary profile {0}': 'Đã đóng và xoá profile tạm {0}',
  'Opened temporary profile {0}': 'Đã mở profile tạm {0}',
  // --- Vault without a password, custom fields ---
  '{0} fields': '{0} trường',
  'Reveal {0}': 'Hiện {0}',
  'No operating system key is available (running outside the desktop app, and OUTIS_VAULT_KEY is not set). A master password is optional: leave it empty and the vault key is kept in a .vault-key file next to the vault — convenient, but anyone who copies the whole data folder can read the vault. With a master password you enter it every time the server starts, and losing it means losing the vault.':
    'Không có khoá của hệ điều hành (đang chạy ngoài app desktop và chưa đặt OUTIS_VAULT_KEY). Mật khẩu kho là tuỳ chọn: để trống thì khoá mở kho được cất trong file .vault-key cạnh kho — tiện, nhưng ai chép được cả thư mục dữ liệu là đọc được kho. Đặt mật khẩu thì phải nhập lại mỗi lần bật server, và mất mật khẩu là mất kho.',
  'Opens automatically with OUTIS_VAULT_KEY': 'Tự mở bằng khoá OUTIS_VAULT_KEY',
  'Opens automatically with the key in .vault-key': 'Tự mở bằng khoá trong file .vault-key',
  'No master password': 'Không mật khẩu kho',
  'Add an account (username, password, 2FA secret) or any name/value pairs such as an API key, then assign it to profiles in the profile settings. Workflows use {{cred.facebook.password}} or {{cred.openai.api_key}}; agents use outis_type with the secret parameter.':
    'Thêm tài khoản (tên đăng nhập, mật khẩu, khoá bí mật 2FA) hoặc cặp tên/giá trị tuỳ ý như API key, rồi gán cho profile trong cấu hình profile. Workflow dùng {{cred.facebook.password}} hoặc {{cred.openai.api_key}}; agent dùng outis_type với tham số secret.',
  'Set a master password (optional)': 'Đặt mật khẩu kho xác thực (tuỳ chọn)',
  'At least 8 characters. Needed to reveal secret values, export the vault and use high security mode.':
    'Ít nhất 8 ký tự. Cần để xem giá trị bí mật (Hiện), xuất kho và dùng chế độ bảo mật cao.',
  'Turn off master password': 'Tắt mật khẩu kho',
  'Turning off the master password switches to convenient mode: the vault key is kept in a .vault-key file next to the vault. Secret values can no longer be revealed and the vault cannot be exported until you set a master password again.':
    'Tắt mật khẩu kho sẽ chuyển sang chế độ tiện lợi: khoá mở kho được cất trong file .vault-key cạnh kho. Không xem được giá trị bí mật và không xuất kho được nữa cho tới khi đặt lại mật khẩu.',
  'Turning off the master password switches to convenient mode (opens automatically with the operating system key). Secret values can no longer be revealed and the vault cannot be exported until you set a master password again.':
    'Tắt mật khẩu kho sẽ chuyển sang chế độ tiện lợi (tự mở bằng khoá của hệ điều hành). Không xem được giá trị bí mật và không xuất kho được nữa cho tới khi đặt lại mật khẩu.',
  'Turning off the master password: the vault still opens automatically as it does now, but secret values can no longer be revealed and the vault cannot be exported until you set a master password again.':
    'Tắt mật khẩu kho: kho vẫn tự mở như hiện tại, nhưng không xem được giá trị bí mật và không xuất kho được nữa cho tới khi đặt lại mật khẩu.',
  'No operating system key: convenient mode keeps the vault key in a .vault-key file next to the vault.':
    'Không có khoá của hệ điều hành: chế độ tiện lợi cất khoá mở kho trong file .vault-key cạnh kho.',
  'Enter the current master password.': 'Nhập mật khẩu kho xác thực hiện tại.',
  'Master password turned off': 'Đã tắt mật khẩu kho xác thực',
  'Leave password, 2FA and secret values empty to keep them — the app cannot read the old values':
    'Để trống ô mật khẩu, 2FA và giá trị bí mật nếu muốn giữ nguyên — giao diện không đọc được giá trị cũ',
  'One account or one set of keys, assignable to many profiles':
    'Một tài khoản hoặc một bộ khoá, gán được cho nhiều profile',
  'Login account': 'Tài khoản đăng nhập',
  'API key / custom': 'API key / tuỳ chỉnh',
  'Credential type': 'Loại thông tin xác thực',
  'Custom fields': 'Trường tuỳ chỉnh',
  'Add field': 'Thêm trường',
  'Name/value pairs, e.g. api_key. Use them in workflows as {{cred.<service>.<name>}} — typed into a field, or inside the headers/body of an http step. Secret fields are never shown again; turn "secret" off for plain values such as client_id.':
    'Cặp tên/giá trị, ví dụ api_key. Dùng trong workflow bằng {{cred.<dịch vụ>.<tên>}} — gõ vào ô, hoặc trong headers/body của bước http. Trường bí mật không bao giờ hiện lại; tắt "bí mật" cho giá trị thường như client_id.',
  'Domains (facebook.com — includes subdomains, https only) or full origins (http://127.0.0.1:8080), comma separated. For an API key: the API\'s domain, e.g. api.openai.com.':
    'Tên miền (facebook.com — gồm cả tên miền con, chỉ https) hoặc origin đầy đủ (http://127.0.0.1:8080). Cách nhau bằng dấu phẩy. Với API key: tên miền của API, ví dụ api.openai.com.',
  'Field name': 'Tên trường',
  'value': 'giá trị',
  'Value': 'Giá trị',
  'Secret (click to make it a plain value)': 'Bí mật (bấm để thành giá trị thường)',
  'Plain value (click to make it secret)': 'Giá trị thường (bấm để thành bí mật)',
  'Secret': 'Bí mật',
  'Plain value': 'Giá trị thường',
  'Remove field': 'Xoá trường',
  'No fields yet.': 'Chưa có trường nào.',
  'Enter a name for every custom field.': 'Nhập tên cho mọi trường tuỳ chỉnh.',
  'Reveal {0} of {1}': 'Hiện {0} của {1}',
  'The vault has no master password, so nobody can reveal secret values — not even you. Set a master password in Vault settings to use Reveal.':
    'Kho chưa có mật khẩu: không ai xem lại được giá trị bí mật, kể cả bạn. Đặt mật khẩu kho trong Cài đặt kho để dùng nút Hiện.',
  'Frozen': 'Đã đóng băng',
  'Uptime': 'Thời gian chạy',
  'Process': 'Tiến trình',
  'Pass': 'Đạt',
  'Warn': 'Cảnh báo',
  'Fail': 'Không đạt',
  'Go to Profiles': 'Sang mục Profile',
  'Test': 'Kiểm tra',
  'Passphrase': 'Cụm mật khẩu',
  'Export': 'Xuất',
  'Import': 'Nhập',
  'Service': 'Dịch vụ',
  'Username / email': 'Tên đăng nhập / email',
  // --- Sidebar, page titles, profile states ---
  'Profiles': 'Profile',
  'Sessions': 'Phiên chạy',
  'Credentials': 'Thông tin xác thực',
  'Workflows': 'Workflow',
  'Appearance': 'Giao diện',
  'Light': 'Sáng',
  'Dark': 'Tối',
  'All': 'Tất cả',
  'Stopped': 'Đã dừng',
  'Error': 'Lỗi',
  'New profile': 'Profile mới',
  'Stop all': 'Dừng tất cả',
  'Save changes': 'Lưu thay đổi',
  '{0} running': '{0} đang chạy',
  'Starting…': 'Đang mở…',
  'Proxy error': 'Lỗi proxy',
  'Stop': 'Dừng',
  'Start': 'Mở',
  // --- Credentials ---
  'Auto login': 'Tự đăng nhập',
  '— unassign —': '— bỏ gán —',
  '{0} (no longer in the vault)': '{0} (không còn trong kho)',
  'No credential assigned.': 'Chưa gán thông tin xác thực nào.',
  'The credential vault is locked — unlock it under Credentials to change this.':
    'Kho xác thực đang khoá — hãy mở khoá ở mục Thông tin xác thực rồi quay lại đây.',
  '+ Assign another credential…': '+ Gán thêm thông tin xác thực…',
  'Add an account under Credentials first.': 'Thêm tài khoản ở mục Thông tin xác thực trước.',
  'Workflows with an ensureLogin step log in with the credential assigned here when the session has expired.':
    'Workflow có bước ensureLogin sẽ dùng thông tin xác thực gán ở đây để tự đăng nhập khi hết phiên.',
  '(no username)': '(chưa có tên đăng nhập)',
  'This record cannot be decrypted — the vault file was edited (for example its domains) or is corrupt. This credential cannot be typed.':
    'Không giải mã được bản ghi này — file kho đã bị sửa (ví dụ đổi tên miền) hoặc bị hỏng, nên không dùng được thông tin xác thực này.',
  'Auto login paused on every profile: {0} (detected on {1}).':
    'Tạm dừng tự đăng nhập trên mọi profile: {0} (phát hiện ở {1}).',
  'Resolved': 'Đã xử lý',
  'Password': 'Mật khẩu',
  '2FA code': 'Mã 2FA',
  'Copy code': 'Sao chép mã',
  'not used': 'không dùng',
  'Typed only on': 'Chỉ dùng trên',
  'not assigned to any profile — assign it in the profile settings':
    'chưa gán cho profile nào — gán trong cấu hình profile',
  'Reveal': 'Hiện',
  'Delete credential {0}': 'Xoá thông tin xác thực {0}',
  'No credential vault yet': 'Chưa có kho xác thực',
  'The vault will be locked with the operating system key and opens automatically when the app runs. A master password is optional: you need it to reveal passwords and to export.':
    'Kho sẽ được mã hoá bằng khoá của hệ điều hành và tự mở khi chạy app. Mật khẩu kho xác thực là tuỳ chọn: cần nó để xem mật khẩu và xuất kho.',
  'No operating system key is available (running outside the desktop app, and OUTIS_VAULT_KEY is not set), so the vault is locked with a master password. Lose the master password and you lose the vault.':
    'Không có khoá của hệ điều hành (đang chạy ngoài app desktop và chưa đặt OUTIS_VAULT_KEY), nên kho chỉ mở được bằng mật khẩu kho xác thực. Mất mật khẩu là mất toàn bộ kho.',
  'Master password': 'Mật khẩu kho xác thực',
  'optional, at least 8 characters': 'tuỳ chọn, ít nhất 8 ký tự',
  'at least 8 characters': 'ít nhất 8 ký tự',
  'Create vault': 'Tạo kho',
  'Vault is locked': 'Kho đang khoá',
  'Workflows and agents cannot type any credential until it is unlocked.':
    'Workflow và agent chưa dùng được thông tin xác thực nào cho tới khi kho được mở khoá.',
  'Unlock': 'Mở khoá',
  'High security': 'Bảo mật cao',
  'Convenient': 'Tiện lợi',
  'Opened with the master password, locks itself after {0} idle minutes':
    'Mở bằng mật khẩu kho xác thực, tự khoá sau {0} phút không dùng',
  'Opens automatically with the operating system key': 'Tự mở bằng khoá của hệ điều hành',
  'TOTP generator': 'Tạo mã TOTP',
  'Vault settings': 'Cài đặt kho',
  'Lock now': 'Khoá ngay',
  'Login accounts for workflows and agents. Passwords stay in an encrypted vault and are typed only on their own website.':
    'Tài khoản đăng nhập cho workflow và agent. Mật khẩu được cất trong kho mã hoá và chỉ được điền trên đúng website của nó.',
  'Add credential': 'Thêm thông tin xác thực',
  'No credentials yet': 'Chưa có thông tin xác thực nào',
  'Add an account (username, password, 2FA secret), then assign it to profiles in the profile settings. Workflows use {{cred.facebook.password}}; agents use outis_type with secret.':
    'Thêm tài khoản (tên đăng nhập, mật khẩu, khoá bí mật 2FA) rồi gán cho profile trong cấu hình profile. Workflow dùng {{cred.facebook.password}}; agent dùng outis_type với tham số secret.',
  'Enter the master password.': 'Nhập mật khẩu kho xác thực.',
  'The master password needs at least 8 characters.': 'Mật khẩu kho xác thực cần ít nhất 8 ký tự.',
  'Credential vault created': 'Đã tạo kho xác thực',
  'Unlocked': 'Đã mở khoá',
  'Credential vault settings': 'Cài đặt kho xác thực',
  'Every change here needs the current master password (if one is set).':
    'Mỗi thay đổi ở đây cần mật khẩu kho xác thực hiện tại (nếu đã đặt).',
  'Change master password': 'Đổi mật khẩu kho xác thực',
  'Set master password': 'Đặt mật khẩu kho xác thực',
  'Current master password': 'Mật khẩu kho xác thực hiện tại',
  'New master password': 'Mật khẩu kho xác thực mới',
  'At least 8 characters. Needed to reveal passwords, to export, and for high security mode.':
    'Ít nhất 8 ký tự. Cần để xem mật khẩu, xuất kho và dùng chế độ bảo mật cao.',
  'Change': 'Đổi',
  'Set': 'Đặt',
  'Remove master password': 'Gỡ mật khẩu kho xác thực',
  'Mode': 'Chế độ',
  'Convenient: the vault opens with the operating system key and agents can use it right away. High security: the operating system key is removed, only the master password opens the vault, and it locks itself when idle — malware that can read the keystore still cannot open it.':
    'Tiện lợi: kho tự mở bằng khoá của hệ điều hành, agent dùng được ngay. Bảo mật cao: bỏ khoá hệ điều hành, chỉ mật khẩu kho xác thực mới mở được và kho tự khoá khi không dùng — mã độc đọc được kho khoá của hệ điều hành cũng không mở được kho.',
  'Convenient mode needs the desktop app (operating system keystore) or OUTIS_VAULT_KEY.':
    'Chế độ tiện lợi cần app desktop (dùng kho khoá của hệ điều hành) hoặc biến OUTIS_VAULT_KEY.',
  'Auto-lock after (minutes)': 'Tự khoá sau (phút)',
  'Move to another machine': 'Chuyển sang máy khác',
  'The export file is encrypted with its own passphrase; without it the file is unreadable.':
    'File xuất ra được mã hoá bằng cụm mật khẩu riêng; không có cụm mật khẩu này thì không đọc được.',
  'At least 8 characters. Export: choose a new one. Import: the passphrase used at export.':
    'Ít nhất 8 ký tự. Khi xuất: đặt cụm mật khẩu mới. Khi nhập: dùng cụm mật khẩu lúc xuất.',
  'Overwrite matching ids': 'Ghi đè mã trùng',
  'Export needs a master password.': 'Cần mật khẩu kho xác thực để xuất.',
  'Master password saved': 'Đã lưu mật khẩu kho xác thực',
  'Master password removed': 'Đã gỡ mật khẩu kho xác thực',
  'Mode changed': 'Đã đổi chế độ',
  'Saved': 'Đã lưu',
  'The passphrase needs at least 8 characters.': 'Cụm mật khẩu cần ít nhất 8 ký tự.',
  'Exported {0} credentials': 'Đã xuất {0} thông tin xác thực',
  'The file is not a vault export JSON.': 'File này không phải file xuất của kho.',
  'Imported: {0} new, {1} overwritten, {2} skipped': 'Đã nhập: {0} mới, {1} ghi đè, {2} bỏ qua',
  'Leave password and 2FA empty to keep them — the interface cannot read the old values':
    'Để trống ô mật khẩu và 2FA nếu muốn giữ nguyên — giao diện không đọc được giá trị cũ',
  'One account, assignable to many profiles': 'Một tài khoản, gán được cho nhiều profile',
  'Credential id': 'Mã thông tin xác thực',
  'Profiles and the audit log refer to this id': 'Profile và nhật ký sử dụng đều tham chiếu theo mã này',
  'Assigned to profiles, so it cannot change': 'Đang gán cho profile nên không đổi được',
  'e.g. Shop page': 'ví dụ: Page bán hàng',
  'empty = keep': 'để trống = giữ nguyên',
  '2FA secret (TOTP)': 'Khoá bí mật 2FA (TOTP)',
  'Remove 2FA from this credential': 'Bỏ 2FA khỏi thông tin xác thực này',
  'Only type on these sites': 'Chỉ dùng trên các trang',
  'empty = the service default': 'để trống = mặc định của dịch vụ',
  'Domains (facebook.com — includes subdomains, https only) or full origins (http://127.0.0.1:8080), separated by commas.':
    'Tên miền (facebook.com — gồm cả tên miền con, chỉ https) hoặc origin đầy đủ (http://127.0.0.1:8080). Cách nhau bằng dấu phẩy.',
  'Enter a service, e.g. facebook.': 'Nhập tên dịch vụ, ví dụ facebook.',
  'Enter a credential id.': 'Nhập mã thông tin xác thực.',
  '{0} profiles still use this credential': '{0} profile còn gán thông tin xác thực này',
  'Open the settings of each profile below, unassign this credential, then come back to delete it.':
    'Mở cấu hình từng profile dưới đây, bỏ gán thông tin xác thực này, rồi quay lại xoá.',
  'Delete credential {0}?': 'Xoá thông tin xác thực {0}?',
  'The password and 2FA secret stored in the vault go with it. The account on the site is not affected.':
    'Mật khẩu và khoá bí mật 2FA lưu trong kho cũng mất theo. Tài khoản trên website không bị ảnh hưởng.',
  'Reveal password of {0}': 'Hiện mật khẩu {0}',
  'Hidden again after 30 seconds': 'Tự ẩn sau 30 giây',
  'Enter the master password. Every reveal is written to the audit log.':
    'Nhập mật khẩu kho xác thực. Mỗi lần xem đều được ghi vào nhật ký sử dụng.',
  'Copy': 'Sao chép',
  'Try a secret before saving it, or get a code for an account you have not stored. The secret is not kept.':
    'Thử một khoá bí mật trước khi lưu, hoặc lấy mã cho tài khoản chưa lưu. Khoá này không được lưu lại.',
  'Base32 secret or otpauth://': 'Khoá bí mật base32 hoặc otpauth://',
  '{0} seconds left': 'còn {0} giây',
  'Generate': 'Tạo mã',
  'Password copied': 'Đã sao chép mật khẩu',
  '2FA code copied': 'Đã sao chép mã 2FA',
  'Copied': 'Đã sao chép',
  'Vault locked': 'Đã khoá kho',
  'Logged in': 'Đã đăng nhập',
  'Logged out': 'Chưa đăng nhập',
  'Needs verification': 'Cần xác minh',
  'Wrong password': 'Sai mật khẩu',
  'Disabled': 'Bị vô hiệu hoá',
  'Login failed': 'Lỗi đăng nhập',
  // --- Shell, navigation, shared states ---
  'Main navigation': 'Điều hướng chính',
  'Profile settings': 'Cấu hình profile',
  'Process status': 'Trạng thái tiến trình',
  'Disconnected': 'Mất kết nối',
  'No token on this page': 'Trang chưa có token',
  'Cannot reach the Local API': 'Không gọi được Local API',
  'No token on this page. Run `npm run ui`, then open http://127.0.0.1:7777/':
    'Trang chưa có token. Chạy `npm run ui` rồi mở http://127.0.0.1:7777/',
  'Cannot reach the Local API — is the server still running?': 'Không gọi được Local API — server còn chạy không?',
  'Status stream closed — is the server still running?': 'Luồng trạng thái đã đóng — server còn chạy không?',
  'Reload': 'Tải lại',
  'Close': 'Đóng',
  'Cancel': 'Huỷ',
  'Save': 'Lưu',
  'Add': 'Thêm',
  'Edit': 'Sửa',
  'Delete': 'Xoá',
  'Run': 'Chạy',
  'yes': 'có',
  'no': 'không',
  'none': 'không có',
  'unreadable': 'không đọc được',
  'Nothing changed': 'Không có gì thay đổi',
  'No description': 'Không có mô tả',
  // --- Profiles ---
  'Search by name, IP, time zone…': 'Tìm theo tên, IP, múi giờ…',
  'Filter profiles': 'Lọc profile',
  'No profile matches': 'Không có profile nào khớp',
  'No profiles yet': 'Chưa có profile nào',
  'Clear the active filter or create a new profile.': 'Bỏ bộ lọc đang bật hoặc tạo một profile mới.',
  'Create your first profile to get started.': 'Tạo profile đầu tiên để bắt đầu.',
  'Clear filter': 'Bỏ lọc',
  'Create profile': 'Tạo profile',
  'Profile name': 'Tên profile',
  'letters, digits, "_", "." and "-"': 'chữ, số, "_", "." và "-"',
  'for example Facebook Shop 1': 'ví dụ Shop Facebook 1',
  'Rename': 'Đổi tên',
  'Rename {0}': 'Đổi tên {0}',
  'Renamed to {0}': 'Đã đổi tên thành {0}',
  'Logins, settings and the fingerprint stay as they are.': 'Tài khoản đã đăng nhập, cài đặt và fingerprint giữ nguyên.',
  'ID (for AI apps and scripts)': 'ID (cho ứng dụng AI và script)',
  'Any name you like, spaces included. You can rename it later.': 'Đặt tên tuỳ ý, có dấu cách cũng được. Sau này đổi lại được.',
  'A separate browser identity with its own data directory':
    'Tạo một danh tính trình duyệt tách biệt, có thư mục dữ liệu riêng',
  'Copies the contents with a copy-on-write clone; the device identity is generated fresh':
    'Sao chép nội dung bằng clone copy-on-write; định danh thiết bị được tạo mới',
  'Enter a profile name.': 'Nhập tên profile.',
  'Open settings': 'Mở cấu hình',
  'Duplicate': 'Nhân bản',
  'Duplicate (close it first)': 'Nhân bản (cần đóng trước)',
  'Copy CDP endpoint': 'Sao chép endpoint CDP',
  'Delete (close it first)': 'Xoá (cần đóng trước)',
  'Cannot be undone': 'Không thể hoàn tác',
  'Delete for good': 'Xoá vĩnh viễn',
  'Archived': 'Đã nén',
  'Freeze': 'Đóng băng',
  'Resume': 'Tiếp tục',
  'frozen': 'đã đóng băng',
  'resumed': 'đã tiếp tục',
  'All closed': 'Đã đóng toàn bộ',
  'Endpoint copied': 'Đã sao chép endpoint',
  'The browser refused to copy': 'Trình duyệt không cho sao chép',
  // --- Sessions ---
  'Running Chrome processes and their local DevTools endpoints':
    'Tiến trình Chrome đang chạy và endpoint DevTools cục bộ',
  'Running': 'Đang chạy',
  'Memory in use': 'RAM đang dùng',
  'No session is running': 'Chưa có phiên nào đang chạy',
  'Start a profile under Profiles to see its memory, CPU and debug WebSocket.':
    'Mở một profile ở mục Profile để xem RAM, CPU và WebSocket gỡ lỗi của nó.',
  // --- Profile settings (drawer) ---
  'Check network': 'Kiểm tra mạng',
  'Open with a window': 'Mở có cửa sổ',
  'Reopened {0} with a window': 'Đã mở lại {0} có cửa sổ',
  'start the profile first': 'cần mở profile trước',
  'Loading the proxy list…': 'Đang tải danh sách proxy…',
  'Pick one from Proxies so you never retype a password per profile.':
    'Chọn từ mục Proxy để không phải gõ lại mật khẩu ở mỗi profile.',
  'No saved proxies yet — add one under Proxies, or type a URL below.':
    'Chưa lưu proxy nào — thêm ở mục Proxy, hoặc nhập thẳng một dòng URL bên dưới.',
  'Change proxy (type it)': 'Đổi proxy (nhập trực tiếp)',
  'Leave empty to keep it, or if you picked one above. The API only returns masked passwords, so retype the whole line to change it.':
    'Để trống nếu giữ nguyên, hoặc nếu đã chọn ở ô trên. API chỉ trả mật khẩu đã che nên muốn đổi thì nhập lại cả dòng.',
  'Time zone': 'Múi giờ',
  'Language': 'Ngôn ngữ',
  'Archive on close': 'Nén khi đóng',
  'The folder becomes a .tar.zst beside it, unpacked on next start':
    'Thư mục thành .tar.zst cạnh nó, tự bung khi mở lại',
  'Saves disk, slightly slower to reopen': 'Tiết kiệm đĩa, mở lại chậm hơn một chút',
  'Reopen last page': 'Mở lại trang web cuối',
  'Starting the profile opens the last web page it was on': 'Mở profile là vào lại trang web cuối cùng đã mở',
  'Run without a window (headless)': 'Chạy không cửa sổ (headless)',
  'No window on screen; drive it through MCP or the Local API':
    'Không hiện cửa sổ; chỉ điều khiển qua MCP hoặc Local API',
  'Remove proxy': 'Bỏ proxy',
  'Pick a saved proxy OR type a URL — not both': 'Chọn proxy đã lưu HOẶC nhập một dòng URL, đừng làm cả hai',
  'You picked a saved proxy and typed a URL. Keep only one.':
    'Bạn vừa chọn proxy đã lưu vừa nhập URL. Chỉ giữ lại một.',
  'Advanced': 'Nâng cao',
  'time zone, language, device fingerprint': 'múi giờ, ngôn ngữ, dấu vân tay thiết bị',
  'OS the site sees': 'Hệ điều hành mà website nhìn thấy',
  '— this machine\'s —': '— theo máy —',
  'Fingerprint seed': 'Seed vân tay',
  'derived from the profile ID': 'suy từ ID của profile',
  'OS version': 'Phiên bản hệ điều hành',
  'from the seed': 'theo seed',
  'For example 15.2.0 (macOS) or 19.0.0 (Windows 11).': 'Ví dụ 15.2.0 (macOS) hoặc 19.0.0 (Windows 11).',
  'CPU cores': 'Số nhân CPU',
  '— from the seed —': '— theo seed —',
  'Browser': 'Trình duyệt',
  'The seed picks the memory, GPU, audio noise and every field left empty above. Memory and GPU have no setting of their own.':
    'Seed chọn RAM, GPU, nhiễu audio và mọi ô để trống ở trên. RAM và GPU không có tuỳ chọn riêng.',
  'Real audio of this machine': 'Audio thật của máy',
  'No audio noise: sites see this machine\'s real audio output':
    'Tắt nhiễu audio, website thấy đúng âm thanh của máy này',
  'Real GPU of this machine': 'GPU thật của máy',
  'WebGL reports this machine\'s GPU instead of the one the seed picks':
    'WebGL báo đúng GPU của máy này thay vì GPU do seed chọn',
  'Switch to a brand-new device: a new seed, the settings above cleared.':
    'Đổi sang một thiết bị hoàn toàn mới: seed mới, bỏ các tuỳ chọn ở trên.',
  'New fingerprint': 'Tạo lại vân tay',
  'This machine\'s real GPU does not fit the chosen OS: turn off "Real GPU" or choose this machine\'s OS.':
    'GPU thật của máy này không khớp với hệ điều hành đã chọn: tắt "GPU thật" hoặc chọn lại hệ điều hành của máy.',
  'The chosen OS has no such version (for example macOS 15.2.0, Windows 19.0.0, Linux 6.8.0).':
    'Phiên bản này không có trên hệ điều hành đã chọn (ví dụ macOS 15.2.0, Windows 19.0.0, Linux 6.8.0).',
  'Sites are told another OS, but the fonts, keyboard and GPU features stay this machine\'s: check pages spot it easily.':
    'Website được báo là hệ điều hành khác, nhưng font, bàn phím và tính năng GPU vẫn là của máy này: trang kiểm tra dễ thấy.',
  'A fixed time zone behind a proxy: if the proxy changes country, it no longer matches the IP. Use auto.':
    'Múi giờ cố định trong khi có proxy: nếu proxy đổi quốc gia, múi giờ sẽ lệch với IP. Nên để auto.',
  'A fixed language behind a proxy: if the proxy changes country, it no longer matches the IP. Use auto.':
    'Ngôn ngữ cố định trong khi có proxy: nếu proxy đổi quốc gia, ngôn ngữ sẽ lệch với IP. Nên để auto.',
  'Change the device of {0}?': 'Đổi thiết bị của {0}?',
  'This profile has been opened before, so it may hold cookies and logins. Sites that know an account will see it move to another device, which is easy to flag.':
    'Profile này đã từng được mở nên có thể đang giữ cookie và phiên đăng nhập. Website biết tài khoản sẽ thấy nó chuyển sang một thiết bị khác, một dấu hiệu dễ bị gắn cờ.',
  'For a whole new identity, use "New fingerprint" and delete the data too.':
    'Muốn một danh tính mới hẳn thì dùng "Tạo lại vân tay" và xoá luôn dữ liệu.',
  'Change it anyway': 'Vẫn đổi thiết bị',
  'Keeping the cookies lets sites see the old accounts on the new device and link the two identities.':
    'Giữ cookie thì website thấy các tài khoản cũ trên thiết bị mới và nối hai danh tính với nhau.',
  'Close {0} before making a new fingerprint': 'Đóng {0} trước khi tạo lại vân tay',
  'New fingerprint for {0}?': 'Tạo lại vân tay cho {0}?',
  'The seed and the device settings are replaced; the OS, proxy, time zone and language stay.':
    'Seed cũ và các tuỳ chọn thiết bị bị thay hết; hệ điều hành, proxy, múi giờ và ngôn ngữ giữ nguyên.',
  'Also delete cookies, logins and history': 'Xoá luôn cookie, phiên đăng nhập và lịch sử',
  'Cannot be undone: every account in the profile gets logged out. Downloaded files are kept.':
    'Không thể hoàn tác: mọi tài khoản trong profile sẽ bị đăng xuất. File đã tải về vẫn giữ.',
  '{0}: new fingerprint (seed {1}), browsing data deleted': '{0}: vân tay mới (seed {1}), đã xoá dữ liệu duyệt web',
  '{0}: new fingerprint (seed {1})': '{0}: vân tay mới (seed {1})',
  'The fingerprint seed must be a whole number.': 'Seed vân tay phải là số nguyên.',
  'The OS version looks like 15.2.0.': 'Phiên bản hệ điều hành có dạng 15.2.0.',
  // --- Network check ---
  'WebRTC leaks no other IP': 'WebRTC không lộ IP nào khác',
  'Network layer is clean': 'Mạng không rò rỉ',
  'Measured on the running profile, without closing it': 'Đo trên chính profile đang mở, không đóng nó',
  // --- Proxy ---
  'Proxy': 'Proxy',
  '— no proxy —': '— không dùng proxy —',
  '— do not copy —': '— không chép —',
  'Add proxy': 'Thêm proxy',
  'Pick a saved route, or type a URL below.': 'Chọn một đường đã lưu, hoặc nhập thẳng URL bên dưới.',
  'No saved proxies yet. Use "Add proxy" above, or type a URL below.':
    'Chưa lưu proxy nào. Bấm "Thêm proxy" ở trên, hoặc nhập thẳng URL bên dưới.',
  'Or type a proxy URL': 'Hoặc nhập thẳng URL proxy',
  'For a route you do not want to store.': 'Dùng khi không muốn lưu đường này vào kho proxy.',
  'Exit routes shared by many profiles. Passwords go in, never come back out.':
    'Đường ra dùng chung cho nhiều profile. Mật khẩu nhập vào được, đọc ra thì không.',
  'No proxies yet': 'Chưa có proxy nào',
  'Add an exit route, then assign it to a profile under Profiles. Without one, every profile goes out on this machine’s IP.':
    'Thêm một đường ra rồi gán cho profile ở mục Profile. Không có proxy thì mọi profile đi thẳng bằng IP của máy này.',
  'An empty URL keeps the current one — the API never returns the password, so it cannot be pre-filled':
    'URL để trống là giữ nguyên — API không trả mật khẩu về nên không điền sẵn lại được',
  'One exit route, shared by many profiles': 'Một đường ra, nhiều profile dùng chung',
  'Proxy code': 'Mã proxy',
  'Profiles refer to it by this code': 'Profile tham chiếu bằng mã này',
  'Label': 'Nhãn',
  'Leave empty to keep it. To change it, retype the whole line, password included.':
    'Để trống nếu giữ nguyên. Muốn đổi thì nhập lại cả dòng, kèm mật khẩu.',
  'socks5://, socks5h:// or http://': 'socks5://, socks5h:// hoặc http://',
  'Note': 'Ghi chú',
  'provider, expiry…': 'nhà cung cấp, hạn dùng…',
  'Enter a proxy code.': 'Nhập mã proxy.',
  'Press Test to see this route’s real exit IP, country and time zone':
    'Bấm Kiểm tra để biết IP thoát, quốc gia và múi giờ thật của đường này',
  'Measuring…': 'Đang đo…',
  'Used by:': 'Profile đang dùng:',
  'not set': 'chưa có',
  'never measured': 'chưa đo lần nào',
  'cannot connect': 'không nối được',
  'proxy unreachable': 'proxy không nối được',
  'proxy is flaky': 'proxy chập chờn',
  'No proxy': 'Không dùng proxy',
  // --- Workflow ---
  'Recorded steps, replayable without asking the model again':
    'Thao tác đã ghi lại, phát lại được mà không cần gọi lại mô hình',
  'No workflows recorded': 'Chưa ghi workflow nào',
  'Have the assistant do it once over MCP, then call outis_record_start / outis_record_save. Next time it replays without thinking it through again.':
    'Nhờ trợ lý làm một lần qua MCP rồi gọi outis_record_start / outis_record_save. Lần sau nó phát lại, không cần suy nghĩ lại từ đầu.',
  'View steps': 'Xem bước',
  ' then Enter': ' rồi Enter',
  // --- Time, small labels ---
  'not started': 'chưa mở',
  'just now': 'vừa xong',
  'yesterday': 'hôm qua',
  'auto (from this machine)': 'auto (theo máy)',
  'auto (from the proxy)': 'auto (theo proxy)',
  'from this machine': 'theo máy',
  'follows the exit IP; without a proxy, this machine': 'theo IP thoát, không proxy thì theo máy',
  '(archived)': '(nén)',
  // --- Inputs, combobox ---
  'Clear search': 'Xoá tìm kiếm',
  'Open list': 'Mở danh sách',
  'Nothing matches': 'Không có mục nào khớp',
  'Options for {0}': 'Tuỳ chọn cho {0}',
  // --- Proxy URL errors ---
  'Enter a proxy URL.': 'Nhập URL proxy.',
  'The port must be between 1 and 65535.': 'Cổng phải nằm trong 1–65535.',
  'Cannot read the URL. Expected: socks5://[user:pass@]host:port':
    'Không đọc được URL. Dạng đúng: socks5://[user:pass@]host:port',
  'Missing host.': 'Thiếu host.',
  'Missing port. Expected: socks5://[user:pass@]host:port': 'Thiếu cổng. Dạng đúng: socks5://[user:pass@]host:port',
  'Drop the path after the port.': 'Bỏ phần đường dẫn phía sau cổng.',
  'A password needs a username.': 'Có mật khẩu thì phải có tên đăng nhập.',
  'The password is empty. Drop the ":" if the proxy needs none.':
    'Mật khẩu đang để trống. Bỏ dấu ":" nếu proxy không cần mật khẩu.',
  'Missing {0}:// at the start.': 'Thiếu {0}:// ở đầu.',
  'The port must be a number, got "{0}".': 'Cổng phải là số, đang là "{0}".',
  'Only {0} is accepted': 'Chỉ nhận {0}',
  // --- Sentences with variables ---
  '"{0}" was removed from the store': '"{0}" đã bị xoá khỏi kho',
  '{0} (no longer in the list)': '{0} (không còn trong danh sách)',
  'proxy "{0}" is no longer in the store': 'proxy "{0}" không còn trong kho',
  'Saved {0}': 'Đã lưu {0}',
  'Deleted {0}': 'Đã xoá {0}',
  'Created {0}': 'Đã tạo {0}',
  'Added {0}': 'Đã thêm {0}',
  'Started {0}': 'Đã mở {0}',
  'Closed {0}': 'Đã đóng {0}',
  '{0} checks failed': '{0} mục không đạt',
  'Duplicate {0}': 'Nhân bản {0}',
  'Broken file — {0}': 'File hỏng — {0}',
  '{0} steps': '{0} bước',
  'Delete {0}': 'Xoá {0}',
  'Delete workflow {0}?': 'Xoá workflow {0}?',
  'Run {0}': 'Chạy {0}',
  'Running {0}': 'Đang chạy {0}',
  'on {0}': 'trên {0}',
  '{0} stopped at step {1}': '{0} dừng ở bước {1}',
  'Ran all {0} steps': 'Chạy hết {0} bước',
  'Measured {0}': 'Đo {0}',
  'Delete proxy {0}': 'Xoá proxy {0}',
  'Edit {0}': 'Sửa {0}',
  'Could not delete {0}': 'Chưa xoá được {0}',
  '{0} profile(s) still use this route': '{0} profile còn đi qua đường này',
  '{0} profile(s) could not be closed': 'Còn {0} profile chưa đóng được',
  '{0}: proxy removed': '{0}: đã bỏ proxy',
  '{0}: {1}': '{0}: {1}',
  '{0} min ago': '{0} phút trước',
  '{0} h ago': '{0} giờ trước',
  '{0} d ago': '{0} ngày trước',
  'proxy returned {0}': 'proxy trả {0}',
  '{0} · {1}/{2} attempts in a minute': '{0} · {1}/{2} lần trong một phút',
  ' · {0}/{1} failed': ' · {0}/{1} lần hỏng',
  'open {0}': 'mở {0}',
  'click {0}': 'bấm {0}',
  'type "{0}" into {1}{2}': 'gõ "{0}" vào {1}{2}',
  'press {0}': 'nhấn phím {0}',
  'wait for {0}': 'chờ thấy {0}',
  'wait for the text "{0}"': 'chờ có chữ "{0}"',
  'read {0} into "{1}"': 'đọc {0} vào "{1}"',
  'sleep {0}ms': 'đợi {0}ms',
  // --- Strings written straight into markup ---
  'then into': 'rồi vào',
  'Loading…': 'Đang tải…',
  'Last start failed:': 'Lần mở gần nhất lỗi:',
  'From the Proxies page': 'Lấy từ mục Proxy',
  'Exit IP': 'IP thoát',
  'Size': 'Dung lượng',
  'Connections / min': 'Kết nối / phút',
  'Failing targets:': 'Đích đang hỏng:',
  'Saved proxy': 'Proxy đã lưu',
  'Profile folder': 'Thư mục profile',
  'Cookies, history, device identity': 'Cookie, lịch sử, danh tính thiết bị',
  'all gone': 'mất hết',
  'To keep it, turn on': 'Muốn giữ lại thì bật',
  'then close it, or duplicate it under another name first.': 'rồi đóng, hoặc nhân bản sang tên khác trước.',
  'Measuring… waiting for WebRTC candidates, about 10 seconds':
    'Đang đo… chờ WebRTC thu thập candidate, khoảng 10 giây',
  'Copy from profile (optional)': 'Sao chép từ profile (tuỳ chọn)',
  'No parameters': 'Không cần tham số',
  'No profiles yet. Create one under Profiles first.': 'Chưa có profile nào. Hãy tạo một profile ở mục Profile trước.',
  'not open, will open automatically': 'chưa mở, sẽ tự mở',
  'Opening {0}': 'Đang mở {0}',
  'Could not open {0}': 'Không mở được {0}',
  'Run on profile': 'Chạy trên profile',
  'This workflow takes no parameters.': 'Workflow này không cần tham số.',
  'Watch the Chrome window to follow along': 'Nhìn sang cửa sổ Chrome để theo dõi',
  'Captured': 'Lấy được',
  'Page when it failed': 'Trang lúc hỏng',
  'The recorded steps will be gone. To run this again later you would have to record it from scratch.':
    'Các bước đã ghi sẽ mất. Muốn chạy lại việc này về sau thì phải ghi lại từ đầu.',
  'Go to Profiles, open each profile below and pick another proxy (or none), then come back and delete.':
    'Sang mục Profile, mở cấu hình từng profile dưới đây và chọn proxy khác (hoặc bỏ proxy), rồi quay lại xoá.',
  'Exit route': 'Đường ra',
  'The stored password goes too. The interface cannot read it, so there is no way to copy it first.':
    'Mật khẩu lưu kèm cũng mất. Giao diện không đọc được nó, nên không có cách nào chép lại trước khi xoá.',
  // --- Added later, sentences with variables ---
  'Delete {0}?': 'Xoá {0}?',
  'Timezone · browser {0}, IP {1}': 'Múi giờ · trình duyệt {0}, IP {1}',
  'Language · {0} · {1}': 'Ngôn ngữ · {0} · {1}',
  'WebRTC leaks another IP · {0}': 'WebRTC lộ IP khác · {0}',
  'value for {{{0}}}': 'giá trị cho {{{0}}}',
  '{0} could not run': '{0} không chạy được',
  'Finished {0}': 'Xong {0}',
  'Deleted workflow {0}': 'Đã xoá workflow {0}',
};

const STORAGE_KEY = 'sb-ui-lang';

/**
 * The starting language: what the user picked, otherwise the system's.
 *
 * The first entry of `navigator.languages` is the user's own first choice, so it wins; the rest of the list is read only
 * when an entry is neither Vietnamese nor English.
 */
const systemLang = () => {
  const list = (typeof navigator !== 'undefined' && (navigator.languages?.length ? navigator.languages : [navigator.language])) || [];
  for (const l of list) {
    if (!l) continue;
    if (String(l).toLowerCase().startsWith('vi')) return 'vi';
    if (String(l).toLowerCase().startsWith('en')) return 'en';
  }
  return 'en';
};

let lang = (() => {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'vi' || saved === 'en') return saved;
  } catch {
    /* private mode blocks localStorage: follow the system */
  }
  return systemLang();
})();

export const getLang = () => lang;

export const LANGS = [
  { code: 'vi', name: 'Tiếng Việt', short: 'VI' },
  { code: 'en', name: 'English', short: 'EN' },
];

/** Switches the language. Returns true only on a real change, so the caller knows whether to re-render. */
export function setLang(code) {
  if (code !== 'vi' && code !== 'en') return false;
  if (code === lang) return false;
  lang = code;
  try {
    localStorage.setItem(STORAGE_KEY, code);
  } catch {
    /* cannot save: still switch for this session */
  }
  if (typeof document !== 'undefined') document.documentElement.lang = code;
  return true;
}

if (typeof document !== 'undefined') document.documentElement.lang = lang;

/**
 * Translates one sentence. `t('Created {0}', name)`.
 *
 * A missing translation returns the English sentence: the wrong language beats showing a key code.
 */
export function t(sentence, ...vars) {
  const text = lang === 'vi' ? (VI[sentence] ?? sentence) : sentence;
  // Always substitute, even with no variables: a missing one leaves a blank, which beats a raw `{0}` on screen that no
  // user could make sense of.
  return text.replace(/\{(\d+)\}/g, (_, i) => String(vars[Number(i)] ?? ''));
}

/** Sentences that have no Vietnamese translation yet, so a test catches a new string added without one. */
export const missingTranslations = (sentences) => sentences.filter((s) => !Object.hasOwn(VI, s));
