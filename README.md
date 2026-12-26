# RTL Smart — اصلاح‌گر هوشمند جهت متن برای اپلیکیشن‌های Pake

RTL Smart یک لایهٔ سبک و دائمی است که روی اپلیکیشن‌های [Pake](https://github.com/tw93/Pake) (پوسته‌های Tauri) نصب می‌شود تا در زمان اجرا:

- متن‌های فارسی/عربی/عبری را **راست‌چین (RTL)** نمایش دهد،
- متن‌های انگلیسی را **چپ‌چین (LTR)** نگه دارد،
- متن‌های ترکیبی (فارسی + انگلیسی) را با یک الگوریتم وزنی هوشمند جهت‌دهی کند،
- کادرهای ورودی، تکست‌اریا و بخش‌های قابل ویرایش (`contenteditable`) را هم‌زمان با تایپ تنظیم کند،
- نشانگرهای لیست (بولت/شماره) را با جهت آیتم هماهنگ کند تا در لیست‌های فارسی سمت راست قرار بگیرند،
- محتوای داینامیک (توییت‌ها، پیام‌های چت، نتایج جستجو، Shadow DOM و iframeهای cross-origin) را به‌صورت زنده پوشش دهد.

پشتیبانی از سه سیستم‌عامل:

| سیستم‌عامل | موتور نمایش | روش تزریق | وضعیت |
|---|---|---|---|
| **Windows** | WebView2 (Chromium) | wrapper exe + host Node.js با CDP | ✅ تست‌شده روی WebView2 واقعی (DeepSeek، Twitter، Excalidraw) |
| **Linux** | WebKitGTK (webkit2gtk-4.0/4.1) | wrapper shell + هوک `LD_PRELOAD` (`linux/rtl-hook.c`) | 🧪 کد و اسکریپت‌ها آماده است؛ نیاز به تست روی لینوکس واقعی دارد |
| **macOS** | WKWebView | wrapper shell + هوک `DYLD_INSERT_LIBRARIES` (`macos/rtl-hook.m`) | 🧪 کد و اسکریپت‌ها آماده است؛ نیاز به تست روی مک واقعی دارد |

> **English documentation:** [README.en.md](README.en.md)

---

## ۱. معماری

### Windows (WebView2)

```
┌──────────────────────────────┐
│  میان‌بر / Taskbar / MSI      │
└──────────────┬───────────────┘
               ▼
┌──────────────────────────────┐     اگر node یا host نبود: اجرای مستقیم orig
│  pake-xxx.exe (RTLWrapper)   │──────────────────────────────────────────────┐
└──────────────┬───────────────┘                                              │
               ▼ (مخفی)                                                        │
┌──────────────────────────────┐                                              │
│  node host.mjs --exe orig    │                                              │
│  1) پورت آزاد 127.0.0.1      │                                              │
│  2) env فقط برای همین فرزند: │                                              │
│     WEBVIEW2_ADDITIONAL_...  │                                              │
│  3) اجرای orig               │                                              │
│  4) اتصال CDP + تزریق موتور  │                                              │
└──────────────┬───────────────┘                                              │
               ▼                                                              ▼
┌──────────────────────────────┐                              ┌──────────────────────────────┐
│  WebView2 (orig)             │                              │  pake-xxx.rtl-orig.exe       │
│  صفحه‌ها، iframeها، داکیومنت │                              │  (بدون تزریق، فقط fallback)  │
│  جدید → engine/rtl-engine.js │                              └──────────────────────────────┘
└──────────────────────────────┘
```

### Linux (WebKitGTK) و macOS (WKWebView)

در لینوکس و مک، Pake از WebView2 استفاده نمی‌کند؛ Tauri/wry محتوای هر پنجره را در یک WebView بومی WebKit نمایش می‌دهد. بنابراین به‌جای CDP، موتور به‌صورت یک **UserScript** به WebView تزریق می‌شود:

```
pake-xxx (wrapper shell)  ──►  pake-xxx.rtl-orig (اپ اصلی)
   │  Linux:  LD_PRELOAD=librtl_smart_hook.so
   │  macOS:  DYLD_INSERT_LIBRARIES=librtl_smart_hook.dylib
   ▼
هوک در پروسهٔ اپ:
   Linux:  webkit_user_content_manager_new()  →  webkit_user_content_manager_add_script()
   macOS:  -[WKWebView initWithFrame:configuration:] / -[WKUserContentController addUserScript:]
   ▼
WebKitUserScript / WKUserScript  (document start، همهٔ فریم‌ها)  →  engine/rtl-engine.js
```

- **Linux** (`linux/rtl-hook.c`): تابع `webkit_user_content_manager_new` را با `LD_PRELOAD` interpose می‌کند (همان تابعی که wry برای هر WebView صدا می‌زند) و موتور را به‌صورت `WebKitUserScript` با زمان‌بندی `DOCUMENT_START` و `ALL_FRAMES` ثبت می‌کند. این هوک در زمان کامپایل به WebKit لینک نمی‌شود و نمادها را با `dlsym(RTLD_NEXT, ...)` پیدا می‌کند؛ بنابراین با یک کامپایلر C ساده و هم با `webkit2gtk-4.0` و هم `4.1` کار می‌کند.
- **macOS** (`macos/rtl-hook.m`): دو متد WebKit را swizzle می‌کند: `-[WKWebView initWithFrame:configuration:]` (افزودن موتور به `userContentController` پیش از ساخت WebView) و `-[WKUserContentController addUserScript:]` (به‌عنوان fallback، هم‌زمان با ثبت اسکریپت‌های اولیهٔ خود Tauri). موتور به‌صورت `WKUserScript` با `WKUserScriptInjectionTimeAtDocumentStart` و `forMainFrameOnly:NO` ثبت می‌شود.

### چرا این روش‌ها؟

بررسی‌های انجام‌شده روی نسخهٔ ویندوز:

1. اپلیکیشن‌ها **Pake / Tauri 2.12.7** هستند و محتوای واقعی را در **WebView2** (Microsoft Edge 144) نمایش می‌دهند؛ بنابراین هدف تزریق، WebView2 است نه خود فایل exe.
2. مسیر افزونهٔ WebView2 (`--load-extension` / `--disable-extensions-except`) آزمایش شد و **کار نکرد**: آرگومان‌ها به موتور می‌رسند ولی افزونه هرگز بارگذاری نمی‌شود (نه هدف افزونه‌ای در CDP ظاهر شد و نه در Preferences ثبت شد).
3. مسیر **CDP (Chrome DevTools Protocol)** با متغیر محیطی `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` آزمایش و تأیید شد:
   - این متغیر با آرگومان‌های خود Tauri ادغام می‌شود و آن‌ها را از بین نمی‌برد.
   - اتصال به WebSocket سطح مرورگر و `Target.setAutoAttach` با `flatten: true` رویداد `Target.attachedToTarget` را برای صفحه‌ها و iframeها می‌دهد.
   - `Page.addScriptToEvaluateOnNewDocument` با `runImmediately: true` موتور را روی صفحات از قبل بارگذاری‌شده هم اجرا می‌کند.
4. متغیر محیطی **به‌صورت سراسری تنظیم نمی‌شود**؛ فقط برای پروسهٔ فرزندِ همان اپ ست می‌شود تا پورت دیباگ برای برنامه‌های دیگر WebView2 (بانک‌ها، DentalDB، PC Manager و ...) باز نشود.
5. در لینوکس/مک، wry برای هر WebView یک `WebKitUserContentManager` / `WKUserContentController` می‌سازد و اسکریپت‌های اولیهٔ Tauri را روی آن ثبت می‌کند؛ هوک دقیقاً روی همین نقطه می‌نشیند و هیچ نیازی به پورت دیباگ یا تغییر کد اپ ندارد.

### اجزا

| مسیر | نقش |
|---|---|
| `engine/rtl-engine.js` | موتور تزریق‌شده در صفحه: تشخیص جهت، اعمال `dir` و تراز، MutationObserver، مدیریت ورودی‌ها، لیست‌ها و Shadow DOM |
| `host/host.mjs` | پروسهٔ همراه ویندوز (Node.js): اجرای exe اصلی با پورت خصوصی، اتصال CDP، تزریق موتور در همهٔ صفحه‌ها/iframeها/داکیومنت‌های جدید |
| `wrapper/RTLWrapper.cs` | سورس پوشش‌دهندهٔ C# ویندوز که به‌ازای هر اپ با آیکون خودش کامپایل می‌شود |
| `scripts/Install-RTL.ps1` | نصب‌کنندهٔ ویندوز: تشخیص اپ‌های Pake، کپی runtime، ساخت wrapper، جایگزینی exe |
| `scripts/Uninstall-RTL.ps1` | حذف wrapperها و بازگرداندن exeهای اصلی در ویندوز |
| `Install-RTL.cmd` / `Uninstall-RTL.cmd` | اجرای ساده با دابل‌کلیک در ویندوز (درخواست خودکار دسترسی ادمین) |
| `linux/rtl-hook.c` | هوک `LD_PRELOAD` برای WebKitGTK |
| `linux/install.sh` / `linux/uninstall.sh` | نصب/حذف در لینوکس (تشخیص اپ‌های Pake، ساخت هوک، wrapper کردن باینری‌ها) |
| `macos/rtl-hook.m` | هوک `DYLD_INSERT_LIBRARIES` برای WKWebView |
| `macos/install.sh` / `macos/uninstall.sh` | نصب/حذف در مک (تشخیص `.app`های Pake، ساخت هوک، wrapper و re-sign ad-hoc) |
| `config.json` | تنظیمات موتور |
| `tests/` | صفحهٔ تست ۴۳ سناریویی + سرور محلی + ابزار CDP |
| `analysis/` | خروجی‌های REA برای ۷ اپ ویندوزی (imports، resources، artifact) و خلاصهٔ `rea-summary.json` |
| `README.en.md` | راهنمای انگلیسی |

### نحوهٔ جایگزینی exe در ویندوز

برای هر اپ:

- فایل اصلی `pake-xxx.exe` به `pake-xxx.rtl-orig.exe` تغییر نام می‌دهد.
- wrapper کامپایل‌شده با همان نام `pake-xxx.exe` و با **آیکون خود اپ** (`png\*_256.ico`) قرار می‌گیرد.

بنابراین همهٔ مسیرهای اجرا (میان‌بر Start Menu، دسکتاپ، Taskbar، اجرای مستقیم exe و تیک Launch در MSI) خودکار از wrapper عبور می‌کنند. چون AUMID اپ‌ها (`com.pake.<hash>`) و پوشهٔ پروفایل WebView2 (`%APPDATA%\<ProductName>\EBWebView`) به نام exe وابسته نیستند، گروه‌بندی Taskbar و داده‌های ورود/نشست حفظ می‌شوند.

در لینوکس و مک نیز باینری اصلی به `<name>.rtl-orig` تغییر نام می‌دهد و یک wrapper shell با همان نام و مسیر قبلی قرار می‌گیرد؛ همهٔ میان‌برها، `.desktop`ها و LaunchServices همان wrapper را اجرا می‌کنند.

---

## ۲. نصب و استفاده

### پیش‌نیازها

- **Windows**: Windows 10/11 x64، [Node.js 22+](https://nodejs.org/) (برای host)، .NET Framework 4 (برای کامپایل wrapper با `csc.exe` که در ویندوز موجود است).
- **Linux**: یک کامپایلر C مثل `gcc` یا `clang` (فقط هنگام نصب برای ساخت هوک؛ `sudo apt install build-essential` یا `sudo dnf install gcc`). Node.js لازم نیست.
- **macOS**: Xcode Command Line Tools برای `clang` (`xcode-select --install`). Node.js لازم نیست.

### Windows

```powershell
# با دابل‌کلیک روی Install-RTL.cmd  (خودکار UAC می‌گیرد)
# یا از ریشهٔ مخزن:
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\Install-RTL.ps1
```

نصب‌کننده این اپ‌ها را خودکار پیدا می‌کند:

- هر برنامهٔ نصب‌شده با `Publisher = pake` در رجیستری Uninstall،
- مسیرهای پیش‌فرض `C:\Program Files\{ChatGPT,DeepSeek,Excalidraw,Gemini,Grok,Qwerty,Twitter}`،
- اپ‌هایی که قبلاً در `install-state.json` ثبت شده‌اند.

گزینه‌ها:

```powershell
# فقط اپ‌های خاص
.\scripts\Install-RTL.ps1 -App DeepSeek,Twitter

# پوشش دادن یک exe دلخواه WebView2/Tauri
.\scripts\Install-RTL.ps1 -ExtraExe "C:\Path\To\App.exe"

# فقط نمایش وضعیت بدون تغییر
.\scripts\Install-RTL.ps1 -DryRun
```

نصب **idempotent** است؛ اجرای دوبارهٔ آن اپ‌های پوشش‌داده‌شده را به‌روزرسانی می‌کند (مثلاً بعد از تغییر `host.mjs` یا `rtl-engine.js`).

### Linux

```bash
git clone https://github.com/saeead/rtl-smart.git
cd rtl-smart
chmod +x linux/install.sh linux/uninstall.sh
./linux/install.sh
```

نصب‌کننده این اپ‌ها را خودکار پیدا می‌کند:

- فایل‌های اجرایی `pake-*` در `/usr/bin`، `/usr/local/bin`، `~/.local/bin` و `/opt` (تا دو سطح زیرپوشه)،
- ورودی‌های `.desktop` در `/usr/share/applications`، `/usr/local/share/applications` و `~/.local/share/applications` که `Exec` آن‌ها `pake-*` باشد.

گزینه‌ها:

```bash
./linux/install.sh --dry-run                 # فقط نمایش وضعیت
./linux/install.sh --app /usr/bin/pake-deepseek
./linux/install.sh --app /opt/DeepSeek/pake-deepseek
```

نکات:

- برای مسیرهای سیستمی مثل `/usr/bin`، اسکریپت در صورت نیاز خودش `sudo` را صدا می‌زند.
- **AppImage** به‌صورت خودکار پوشش داده نمی‌شود (فایل AppImage یک ایمیج self-mount است). اگر نسخهٔ `.deb` یا `.rpm` را نصب کنید، باینری در `/usr/bin/pake-<name>` قرار می‌گیرد و خودکار شناسایی می‌شود. برای AppImage می‌توانید آن را با `--appimage-extract` باز کنید و مسیر باینری داخل `squashfs-root` را با `--app` بدهید.
- برای فعال شدن موتور، اپ را ببندید و دوباره باز کنید.
- برای دیباگ، `RTL_SMART_DEBUG=1` را قبل از اجرای اپ ست کنید تا `~/.local/share/rtl-smart/logs/hook.log` نوشته شود.

### macOS

```bash
cd rtl-smart
chmod +x macos/install.sh macos/uninstall.sh
./macos/install.sh
```

نصب‌کننده این اپ‌ها را خودکار پیدا می‌کند:

- `.app`های موجود در `/Applications` و `~/Applications` که `CFBundleIdentifier` آن‌ها با `com.pake` / `com.pake.*` مطابقت دارد، یا نامشان شامل `Pake` است، یا نام باینری‌شان با `pake-` شروع می‌شود.

گزینه‌ها:

```bash
./macos/install.sh --dry-run
./macos/install.sh --app "/Applications/DeepSeek.app"
```

نکات:

- قبل از نصب، اپ موردنظر را ببندید (اسکریپت اجرا بودن آن را بررسی می‌کند).
- پس از جایگزینی wrapper، اسکریپت بستهٔ `.app` را به‌صورت **ad-hoc** دوباره امضا می‌کند (`codesign --force --deep --sign -`) و صفت quarantine را حذف می‌کند تا macOS اجازهٔ تزریق `DYLD_INSERT_LIBRARIES` را بدهد. اگر اپ با Hardened Runtime امضا شده باشد، این مرحله لازم است.
- اگر اپ را از DMG جدید نصب/آپدیت کردید، یک بار دیگر `./macos/install.sh` را اجرا کنید.
- برای دیباگ، `RTL_SMART_DEBUG=1` (در نسخهٔ مک فعلاً لاگ فایل ندارد؛ خروجی خطا را در Console.app ببینید).

### حذف

**Windows:**

```powershell
# دابل‌کلیک روی Uninstall-RTL.cmd
# یا:
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\Uninstall-RTL.ps1
```

**Linux:**

```bash
./linux/uninstall.sh                 # بازگردانی همهٔ اپ‌های ثبت‌شده + حذف runtime
./linux/uninstall.sh --keep-runtime  # فقط بازگردانی اپ‌ها
./linux/uninstall.sh --app /usr/bin/pake-deepseek
```

**macOS:**

```bash
./macos/uninstall.sh
./macos/uninstall.sh --keep-runtime
./macos/uninstall.sh --app "/Applications/DeepSeek.app"
```

در هر سه سیستم‌عامل، wrapperها حذف و فایل‌های اصلی بازگردانده می‌شوند. در ویندوز پوشهٔ `%LOCALAPPDATA%\RTL-Smart` پاک می‌شود (با `-KeepRuntime` می‌توانید لاگ‌ها/تنظیمات را نگه دارید). در لینوکس/مک پوشهٔ `~/.local/share/rtl-smart` حذف می‌شود (مگر با `--keep-runtime`).

---

## ۳. پیکربندی

فایل `config.json` در پوشهٔ runtime:

- Windows: `%LOCALAPPDATA%\RTL-Smart\config.json`
- Linux / macOS: `~/.local/share/rtl-smart/config.json` (یا `$RTL_SMART_HOME/config.json`)

```json
{
  "enabled": true,
  "rtlThreshold": 0.3,
  "ltrThreshold": 0.15,
  "maxTextLength": 6000,
  "observeShadowRoots": true
}
```

| کلید | معنا |
|---|---|
| `enabled` | خاموش/روشن کردن موتور (نیاز به اجرای مجدد اپ) |
| `rtlThreshold` | اگر سهم حروف RTL از کل حروف ≥ این مقدار باشد، جهت RTL انتخاب می‌شود (پیش‌فرض ۰٫۳) |
| `ltrThreshold` | اگر سهم حروف RTL ≤ این مقدار باشد، جهت LTR انتخاب می‌شود (پیش‌فرض ۰٫۱۵) |
| `maxTextLength` | حداکثر طول متن بررسی‌شده برای هر بلوک |
| `observeShadowRoots` | پایش Shadow DOMهای باز و جدید |

پس از تغییر `config.json` کافی است اپ را ببندید و دوباره باز کنید (host در هر اجرا config را می‌خواند؛ هوک‌های لینوکس/مک هم در هر اجرا config را می‌خوانند).

---

## ۴. الگوریتم تشخیص جهت

برای هر بلوک متنی (متنی که مستقیماً داخل یک عنصر است به‌همراه متن عناصر inline مثل `span`, `a`, `strong`, ...):

1. حروف RTL (عربی، فارسی، عبری و فرم‌های نمایشی) و حروف غیر RTL (`\p{L}`) شمرده می‌شوند. ارقام، علائم، ایموجی و فونت‌آیکون‌ها (Private Use Area) نادیده گرفته می‌شوند.
2. اگر هیچ حرف قوی‌ای نبود → متن خنثی است و دست نمی‌خورد (اگر قبلاً علامت‌گذاری شده بود، به حالت اول برمی‌گردد).
3. اگر فقط RTL بود → `rtl`؛ اگر فقط LTR بود → `ltr`.
4. اگر ترکیبی بود:
   - سهم RTL ≥ ۰٫۳ → `rtl`
   - سهم RTL ≤ ۰٫۱۵ → `ltr`
   - در ناحیهٔ میانی → **اولین حرف قوی** تعیین‌کننده است.

نمونه‌ها:

| متن | نتیجه |
|---|---|
| `سلام دنیا` | RTL |
| `Hello world` | LTR |
| `ChatGPT چیست؟` | RTL (اولین حرف قوی فارسی است) |
| `I traveled to تهران last year and it was great.` | LTR (سهم RTL کم است) |
| `تهران is nice` | RTL (اولین حرف قوی فارسی است) |
| `OpenAI GPT-4 توضیح بده` | RTL (سهم RTL ≥ ۰٫۳) |
| `12345 !!!` | خنثی (بدون تغییر) |

### اعمال و نگهداری

- فقط عناصری که **مستقیماً متن دارند** علامت‌گذاری می‌شوند؛ `html`/`body` و کانتینرهای چیدمانی `flex`/`grid` هرگز تغییر جهت نمی‌دهند تا چیدمان صفحه به‌هم نریزد.
- زیردرخت‌های `script`, `style`, `svg`, `canvas`, `video`, `iframe`, `code`, `pre`, `kbd`, `select` و ... نادیده گرفته می‌شوند.
- اگر جهت محاسبه‌شده با جهت فعلی عنصر متفاوت باشد: `dir="rtl|ltr"` و `data-rtl-smart="rtl|ltr"` ست می‌شود و یک استایل سراسری `direction` را تضمین می‌کند.
- تراز فیزیکی فقط وقتی اصلاح می‌شود که با جهت جدید تضاد داشته باشد (`text-align: left/end` برای RTL → `right`؛ `text-align: right/end` برای LTR → `left`). `center` و `justify` دست‌نخورده می‌مانند.
- عناصر inline داخل یک بلوک RTL (مثل `<strong>ChatGPT</strong>` در میان جملهٔ فارسی) جهت خود را جداگانه LTR می‌گیرند.
- **لیست‌ها**: نشانگر `li` در CSS از جهت خود `li` پیروی می‌کند، نه از جهت متن داخل آن. در ساختارهایی مثل `<li><p>متن فارسی</p></li>` که متن داخل فرزند بلوکی است، جهت `li` از روی کل متن آیتم (به‌جز لیست‌های تودرتو) تعیین می‌شود. جهت `ul`/`ol` هم از روی آیتم‌های مستقیم آن تعیین و در حالت RTL فاصلهٔ تورفتگی لیست آینه می‌شود (`padding-left` و `padding-right` جابه‌جا می‌شوند) تا بولت داخل کادر لیست و هم‌تراز با لبهٔ راست متن قرار بگیرد. لیست‌های flex/grid هرگز برعکس نمی‌شوند.
- `input` (متنی/جستجو)، `textarea` و ریشه‌های `contenteditable` از روی مقدار/متن واقعی تنظیم می‌شوند و با رویدادهای `input`, `change`, `compositionend` به‌روز می‌شوند.
- `MutationObserver` روی `document` و Shadow DOMها (باز و همچنین Shadow Rootهایی که بعداً با `attachShadow` ساخته می‌شوند) تغییرات داینامیک را هم‌زمان پردازش می‌کند.
- API تشخیص برای دیباگ: `window.__RTL_SMART_ENGINE__` (`analyze`, `rescan`, `markedCount`, `version`).

---

## ۵. تحلیل REA (نسخهٔ ویندوز)

ابزار [REA](https://github.com/morluto/rea) نسخهٔ ۶٫۸٫۰ روی ۷ exe استخراج‌شده از MSIهای Pake اجرا شد (`rea inspect-artifact`, `rea inspect-pe-imports`, `rea inspect-pe-resources`). خروجی‌های خام در `analysis/rea/` و خلاصه در `analysis/rea-summary.json` است.

| اپ | URL جاسازی‌شده | SHA-256 (۱۶ رقم اول) | حجم (بایت) | قالب / معماری | Imphash (MD5) | تعداد ایمپورت‌ها |
|---|---|---|---|---|---|---|
| ChatGPT | `https://chatgpt.com/` | `13477bf768ef5e1c` | 8,595,456 | PE32+ / amd64 | `fc4f8050a55dd6d677f993dd15179525` | 395 |
| DeepSeek | `https://chat.deepseek.com/` | `3e4481083a8996ae` | 8,570,880 | PE32+ / amd64 | `fc4f8050a55dd6d677f993dd15179525` | 395 |
| Excalidraw | `https://excalidraw.com/` | `e296df48e500cd45` | 8,559,616 | PE32+ / amd64 | `fc4f8050a55dd6d677f993dd15179525` | 395 |
| Gemini | `https://gemini.google.com/` | `aa13e5be1bc9a6cc` | 8,563,200 | PE32+ / amd64 | `fc4f8050a55dd6d677f993dd15179525` | 395 |
| Grok | `https://grok.com/` | `d56fa63a7db8dfee` | 8,613,376 | PE32+ / amd64 | `fc4f8050a55dd6d677f993dd15179525` | 395 |
| Qwerty | `https://qwerty.kaiyi.cool/` | `4a3c023e5fef51d1` | 8,598,016 | PE32+ / amd64 | `fc4f8050a55dd6d677f993dd15179525` | 395 |
| Twitter | `https://x.com/` | `278328a74e8fe960` | 8,564,224 | PE32+ / amd64 | `fc4f8050a55dd6d677f993dd15179525` | 395 |

یافته‌های کلیدی:

- هر ۷ فایل **PE32+ x64**، بدون امضا (NotSigned)، با **imphash یکسان** و ۳۹۵ ایمپورت یکسان هستند: اسکلت مشترک Rust/Tauri (kernel32, user32, ole32, combase, dwmapi, WebView2 به‌صورت داینامیک/استاتیک لودر، ...).
- منابع هر exe: ۱۰ منبع شامل Version Info، آیکون گروه (`RT_GROUP_ICON` با سایزهای 16 تا 128) و Manifest؛ آیکون‌های ۲۵۶ پیکسلی در پوشهٔ `png\*_256.ico` کنار exe قرار دارند.
- URLهای بالا به‌صورت رشته در exe جاسازی شده‌اند و با رفتار واقعی اپ‌ها (بارگذاری همان دامنه‌ها در WebView2) مطابقت دارند.
- نسخهٔ Pake/Tauri (2.12.7) و AUMIDها (`com.pake.<hash>`) از بررسی رشته‌ها/رجیستری و رفتار WebView2 تأیید شد.
- REA روی فایل MSI پشتیبانی نمی‌شود (`unsupported format`)، بنابراین MSIها با `msiexec /a` استخراج و سپس exeهای داخل آن‌ها با REA تحلیل شدند.
- مسیرهای محلی موجود در خروجی‌های خام با `<user>` جایگزین شده‌اند.

---

## ۶. تست و اعتبارسنجی

### تست خودکار موتور (۴۳ سناریو)

صفحهٔ `tests/test-page.html` شامل ۴۳ بررسی است: متن فارسی/انگلیسی/ترکیبی، تراز وسط/چپ اجباری/justify، لیست تودرتو، لیست‌های `<li><p>...</p></li>` فارسی/انگلیسی/ترکیبی/تودرتو، تغییر داینامیک متن لیست و افزودن آیتم، جدول، ورودی‌ها، تکست‌اریا، contenteditable، ظرف RTL با پاراگراف انگلیسی، flex row، `pre/code`، Shadow DOM، عناصر مخفی، محتوای داینامیک، تغییر متن فارسی↔انگلیسی، تایپ در input و سوییچ contenteditable.

```powershell
# سرور محلی
node tests/serve-tests.mjs 8765

# اجرای تست‌ها از طریق CDP روی نمونهٔ در حال اجرای اپ (مثلاً پورت 9345)
node tests/cdp-run.mjs 9345 navigate "http://127.0.0.1:8765/test-page.html" --page "x.com"
node tests/cdp-run.mjs 9345 eval "window.runChecks().then(r => JSON.stringify({total:r.total, failed:r.failed, fails:Object.fromEntries(Object.entries(r.results).filter(([k,v])=>!v.pass))}))" --page "test-page"
```

نتیجهٔ اجرای واقعی روی ویندوز: **۴۳ از ۴۳ موفق** (روی WebView2 اپ Twitter، موتور `1.1.0`).

روی لینوکس/مک، صفحهٔ تست را می‌توان در مرورگر WebKit همان سیستم باز کرد و `window.runChecks()` را از Web Inspector اجرا کرد (یا در اپ Pake پس از نصب، آدرس `http://127.0.0.1:8765/test-page.html` را باز کنید).

### تست‌های زنده روی اپ‌های واقعی (ویندوز)

- **DeepSeek**: موتور نسخهٔ `1.1.0` در صفحهٔ `chat.deepseek.com` فعال است؛ در صفحهٔ چت فارسی همهٔ پاراگراف‌ها، عنوان‌ها و آیتم‌های لیست RTL شدند. در لیست‌های مارک‌داون (`<li><p>...</p></li>`) جهت `ul` و `li` راست‌چین شد، تورفتگی آینه شد (`padding-left: 0`، `padding-right: 18px`) و بولت‌ها به سمت راست، هم‌تراز با متن، منتقل شدند. تست تایپ فارسی در textarea چت: `dir=rtl` و پس از پاک کردن، بازگشت به `ltr`. تست دوباره‌باز شدن اپ (single-instance): نمونهٔ دوم بلافاصله خارج می‌شود و نمونهٔ اصلی دست‌نخورده می‌ماند.
- **Twitter (x.com)**: موتور فعال است؛ در صفحهٔ ورود (فقط انگلیسی) هیچ بلوکی تغییر نکرد؛ با افزودن زندهٔ یک متن فارسی به DOM، بلوک `rtl` و راست‌چین شد و با تغییر به انگلیسی به `ltr` برگشت. iframe خارجی (Google Sign-In) هم به‌عنوان هدف CDP جداگانه موتور را دریافت کرد.
- **Excalidraw**: موتور در `excalidraw.com` فعال است؛ متن‌های آن روی canvas رندر می‌شوند (به محدودیت‌ها نگاه کنید).

### لینوکس و مک

- اسکریپت‌های نصب/حذف با `bash -n` بررسی شده‌اند.
- هوک‌ها بر اساس سورس واقعی `wry` (نسخهٔ Tauri 2) و مستندات WebKitGTK / WebKit نوشته شده‌اند:
  - لینوکس: wry در `create_webview` از `UserContentManager::new()` استفاده می‌کند که به `webkit_user_content_manager_new` نگاشت می‌شود و اسکریپت‌ها را با `webkit_user_content_manager_add_script` اضافه می‌کند.
  - مک: wry از `WKWebView` با `WKUserContentController` استفاده می‌کند و اسکریپت‌های اولیه را با `addUserScript:` ثبت می‌کند.
- **هنوز روی سیستم‌عامل واقعی لینوکس/مک اجرا و تست نشده‌اند.** اگر روی لینوکس یا مک تست کردید و مشکلی دیدید، Issue یا PR باز کنید.

---

## ۷. محدودیت‌ها

- **Excalidraw و بوم‌ها**: متن داخل `<canvas>` عنصر DOM نیست؛ موتور نمی‌تواند متن‌های روی بوم Excalidraw را جهت‌دهی کند (فقط متن‌های HTML رابط کاربری).
- **Shadow DOM بستهٔ ساخته‌شده قبل از بوت موتور**: با wrap کردن `attachShadow` پوشش داده می‌شود، اما Shadow Rootهای closed که پیش از اجرای اسکریپت ساخته شده‌اند قابل دسترسی نیستند (Shadow DOM باز همیشه پوشش داده می‌شود).
- **صفحات داخلی مرورگر** (`edge://`, `chrome://`, `devtools://`, `about:`) قابل تزریق نیستند.
- **پورت دیباگ (ویندوز)**: host یک پورت تصادفی روی `127.0.0.1` باز می‌کند که فقط تا زمان اجرای اپ فعال است. برخی نرم‌افزارهای امنیتی ممکن است به فلگ `--remote-debugging-port` حساس باشند؛ در صورت بروز مشکل، اپ را از لیست پوشش خارج کنید (`Uninstall-RTL.cmd`).
- **برنامه‌های غیر Pake**: فقط اپ‌هایی که با `Publisher=pake` (ویندوز)، مسیرهای پیش‌فرض، `com.pake.*` (مک) یا نام `pake-*` شناسایی شوند (یا با `--app` / `-ExtraExe` داده شوند) پوشش داده می‌شوند.
- **آپدیت/نصب مجدد**: بعد از آپدیت یا نصب مجدد اپ، یک بار دیگر اسکریپت نصب را اجرا کنید.
- **Node.js (ویندوز)**: wrapper برای اجرای host به `node.exe` نیاز دارد. اگر Node حذف شود، wrapper به‌صورت خودکار exe اصلی را بدون تزریق اجرا می‌کند.
- **Linux AppImage**: به‌صورت خودکار پوشش داده نمی‌شود؛ از بستهٔ `.deb`/`.rpm` استفاده کنید یا مسیر باینری استخراج‌شده را با `--app` بدهید.
- **macOS Hardened Runtime / Gatekeeper**: پس از wrapper کردن، بستهٔ `.app` به‌صورت ad-hoc دوباره امضا می‌شود. اگر اپ با Hardened Runtime امضا شده باشد، این کار لازم است؛ در غیر این صورت ممکن است macOS اجرای اپ یا تزریق dylib را مسدود کند. اگر اپ را از DMG جدید نصب کردید، دوباره `macos/install.sh` را اجرا کنید.
- **macOS App Store / sandbox**: اپ‌های sandbox شده اجازهٔ تزریق dylib را نمی‌دهند؛ Pakeها معمولاً sandbox نیستند.

---

## ۸. عیب‌یابی

| مورد | مسیر / دستور |
|---|---|
| لاگ host (ویندوز) | `%LOCALAPPDATA%\RTL-Smart\logs\host.log` |
| تنظیمات | `%LOCALAPPDATA%\RTL-Smart\config.json` (ویندوز) / `~/.local/share/rtl-smart/config.json` (لینوکس/مک) |
| وضعیت نصب (ویندوز) | `%LOCALAPPDATA%\RTL-Smart\install-state.json` |
| وضعیت نصب (لینوکس/مک) | `~/.local/share/rtl-smart/install-state.tsv` |
| مسیر Node (ویندوز) | `%LOCALAPPDATA%\RTL-Smart\node-path.txt` |
| لاگ هوک (لینوکس) | با `RTL_SMART_DEBUG=1` در `~/.local/share/rtl-smart/logs/hook.log` |
| بررسی فعال بودن موتور در اپ | در DevTools/Web Inspector: `window.__RTL_SMART_ENGINE__?.version` و `markedCount` |
| بررسی پورت اپ در حال اجرا (ویندوز) | خط `launch ... port=NNNN` در `host.log` سپس `http://127.0.0.1:NNNN/json/list` |
| تست دستی host (ویندوز) | `node host\host.mjs --exe "C:\Program Files\Twitter\pake-twitter.rtl-orig.exe" --port 9345 --duration 120` |
| بررسی هوک لینوکس | `ldd`/`LD_DEBUG=libs` یا `RTL_SMART_DEBUG=1` و سپس `logs/hook.log` |
| بررسی هوک مک | `DYLD_PRINT_LIBRARIES=1 /Applications/DeepSeek.app/Contents/MacOS/pake-deepseek` و جستجوی `librtl_smart_hook.dylib` |

اگر اپ بدون تزریق باز شد:

- **ویندوز**: بررسی کنید `node.exe` و `%LOCALAPPDATA%\RTL-Smart\host\host.mjs` موجود باشند و `host.log` را ببینید. اگر پورت اشغال باشد، host خودش پورت آزاد بعدی را می‌گیرد.
- **لینوکس**: بررسی کنید `~/.local/share/rtl-smart/librtl_smart_hook.so` و `engine/rtl-engine.js` موجود باشند؛ wrapper را با `sh -x /usr/bin/pake-xxx` اجرا کنید تا `LD_PRELOAD` را ببینید؛ `RTL_SMART_DEBUG=1` را ست کنید.
- **مک**: بررسی کنید `~/.local/share/rtl-smart/librtl_smart_hook.dylib` موجود باشد و `codesign -dv /Applications/DeepSeek.app` امضای ad-hoc را نشان دهد. اگر اپ اصلاً باز نمی‌شود، `./macos/uninstall.sh --app "/Applications/DeepSeek.app"` را اجرا کنید.

---

## ۹. امنیت

- **ویندوز**: پورت دیباگ فقط روی `127.0.0.1` و فقط برای پروسهٔ همان اپ باز می‌شود؛ هیچ متغیر محیطی سراسری (سیستمی/کاربری) تنظیم نمی‌شود. wrapper فقط `host.mjs` محلی و exe اصلی همان پوشه را اجرا می‌کند و در صورت خطا به اجرای مستقیم exe اصلی برمی‌گردد.
- **لینوکس/مک**: هوک فقط در پروسهٔ همان اپ (از طریق wrapper) بارگذاری می‌شود، هیچ پورت شبکه‌ای باز نمی‌کند و فقط فایل محلی `engine/rtl-engine.js` را می‌خواند. wrapper فقط باینری اصلی همان پوشه را اجرا می‌کند.
- موتور هیچ درخواست شبکه‌ای ندارد و فقط DOM صفحه را می‌خواند/تنظیم می‌کند.
- برای حذف کامل: `Uninstall-RTL.cmd` (ویندوز) یا `linux/uninstall.sh` / `macos/uninstall.sh`.

---

## ۱۰. ساختار پروژه

```
rtl-smart/
├─ engine/rtl-engine.js          موتور تزریق‌شده (مشترک بین هر سه سیستم‌عامل)
├─ host/host.mjs                 پروسهٔ همراه CDP (ویندوز)
├─ wrapper/RTLWrapper.cs         سورس wrapper ویندوز
├─ scripts/Install-RTL.ps1       نصب‌کنندهٔ ویندوز
├─ scripts/Uninstall-RTL.ps1     حذف‌کنندهٔ ویندوز
├─ Install-RTL.cmd               اجرای نصب با دابل‌کلیک (ویندوز)
├─ Uninstall-RTL.cmd             اجرای حذف با دابل‌کلیک (ویندوز)
├─ linux/rtl-hook.c              هوک LD_PRELOAD برای WebKitGTK
├─ linux/install.sh              نصب‌کنندهٔ لینوکس
├─ linux/uninstall.sh            حذف‌کنندهٔ لینوکس
├─ macos/rtl-hook.m              هوک DYLD_INSERT_LIBRARIES برای WKWebView
├─ macos/install.sh              نصب‌کنندهٔ مک
├─ macos/uninstall.sh            حذف‌کنندهٔ مک
├─ config.json                   تنظیمات پیش‌فرض
├─ tests/                        صفحهٔ تست، سرور محلی، ابزار CDP
├─ analysis/rea-summary.json     خلاصهٔ تحلیل REA
├─ analysis/rea/*.json           خروجی‌های خام REA برای ۷ اپ
├─ README.md                     راهنمای فارسی
├─ README.en.md                  راهنمای انگلیسی
└─ LICENSE                       مجوز MIT
```
