/*
 * RTL Smart - macOS WKWebView hook
 * --------------------------------
 * Loaded into a Pake (Tauri / wry) application through DYLD_INSERT_LIBRARIES.
 *
 * The hook swizzles two WebKit methods in the application process:
 *   - -[WKWebView initWithFrame:configuration:]  (adds the engine to the
 *     configuration's user content controller before the web view is created)
 *   - -[WKUserContentController addUserScript:]  (fallback: adds the engine as
 *     soon as wry/Tauri registers its own initialization scripts)
 *
 * The engine is registered as a WKUserScript injected at document start in all
 * frames (main page, iframes, popups).
 *
 * Runtime layout (default ~/.local/share/rtl-smart):
 *   engine/rtl-engine.js   injected engine
 *   config.json            optional engine configuration
 */
#import <Foundation/Foundation.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>
#import <dlfcn.h>
#import <pthread.h>
#import <stdlib.h>
#import <string.h>

static IMP g_origInitWithFrameConfiguration = NULL;
static IMP g_origAddUserScript = NULL;
static char *g_engineSource = NULL;
static pthread_once_t g_engineOnce = PTHREAD_ONCE_INIT;
static char g_addedKey;

static void rtls_load_engine(void) {
  @autoreleasepool {
    NSString *home = NSProcessInfo.processInfo.environment[@"RTL_SMART_HOME"];
    if (home.length == 0) {
      const char *xdg = getenv("XDG_DATA_HOME");
      if (xdg && *xdg) {
        home = [[NSString stringWithUTF8String:xdg] stringByAppendingPathComponent:@"rtl-smart"];
      } else {
        home = [NSHomeDirectory() stringByAppendingPathComponent:@".local/share/rtl-smart"];
      }
    }
    NSString *enginePath = [home stringByAppendingPathComponent:@"engine/rtl-engine.js"];
    NSString *configPath = [home stringByAppendingPathComponent:@"config.json"];
    NSString *engine = [NSString stringWithContentsOfFile:enginePath
                                                encoding:NSUTF8StringEncoding
                                                   error:NULL];
    if (engine.length == 0) {
      /* fallback: <directory of this dylib>/engine/rtl-engine.js */
      Dl_info info;
      if (dladdr((void *)&rtls_load_engine, &info) && info.dli_fname) {
        NSString *dir = [[NSString stringWithUTF8String:info.dli_fname] stringByDeletingLastPathComponent];
        enginePath = [dir stringByAppendingPathComponent:@"engine/rtl-engine.js"];
        configPath = [dir stringByAppendingPathComponent:@"config.json"];
        engine = [NSString stringWithContentsOfFile:enginePath
                                          encoding:NSUTF8StringEncoding
                                             error:NULL];
      }
    }
    if (engine.length == 0) return;

    NSString *config = [NSString stringWithContentsOfFile:configPath
                                                encoding:NSUTF8StringEncoding
                                                   error:NULL];
    NSMutableString *src = [NSMutableString string];
    if (config.length > 0) {
      NSString *trim = [config stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
      if ([trim hasPrefix:@"{"]) {
        [src appendFormat:@"window.__RTL_SMART_BOOT_CONFIG__=(%@);\n", trim];
      }
    }
    [src appendString:engine];
    [src appendString:@"\n//# sourceURL=rtl-smart-engine.js\n"];
    g_engineSource = strdup(src.UTF8String);
  }
}

static void rtls_add_engine_script(WKUserContentController *controller) {
  if (!controller) return;
  @synchronized (controller) {
    if (objc_getAssociatedObject(controller, &g_addedKey) != nil) return;
    pthread_once(&g_engineOnce, rtls_load_engine);
    if (!g_engineSource) return;
    NSString *src = [NSString stringWithUTF8String:g_engineSource];
    if (!src) return;
    WKUserScript *script = [[WKUserScript alloc] initWithSource:src
                                                   injectionTime:WKUserScriptInjectionTimeAtDocumentStart
                                                forMainFrameOnly:NO];
    /* mark first so the swizzled addUserScript: does not add the engine twice */
    objc_setAssociatedObject(controller, &g_addedKey, @YES, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    if (g_origAddUserScript) {
      ((void (*)(id, SEL, id))g_origAddUserScript)(controller, @selector(addUserScript:), script);
    } else {
      [controller addUserScript:script];
    }
    [script release];
  }
}

static void rtls_addUserScript(WKUserContentController *self, SEL _cmd, WKUserScript *script) {
  ((void (*)(id, SEL, id))g_origAddUserScript)(self, _cmd, script);
  rtls_add_engine_script(self);
}

static id rtls_initWithFrameConfiguration(WKWebView *self, SEL _cmd, CGRect frame, WKWebViewConfiguration *configuration) {
  @try {
    if (configuration && configuration.userContentController) {
      rtls_add_engine_script(configuration.userContentController);
    }
  } @catch (NSException *e) {
    /* never break the host application */
  }
  return ((id (*)(id, SEL, CGRect, id))g_origInitWithFrameConfiguration)(self, _cmd, frame, configuration);
}

static void rtls_swizzle(Class cls, SEL sel, IMP replacement, IMP *original) {
  Method m;
  if (!cls) return;
  m = class_getInstanceMethod(cls, sel);
  if (!m) return;
  *original = method_setImplementation(m, replacement);
}

__attribute__((constructor)) static void rtls_hook_init(void) {
  @autoreleasepool {
    /* make sure WebKit is loaded before looking up its classes */
    dlopen("/System/Library/Frameworks/WebKit.framework/WebKit", RTLD_LAZY | RTLD_GLOBAL);
    Class wkWebView = objc_getClass("WKWebView");
    Class wkUserContentController = objc_getClass("WKUserContentController");
    if (wkUserContentController) {
      rtls_swizzle(wkUserContentController, @selector(addUserScript:), (IMP)rtls_addUserScript, &g_origAddUserScript);
    }
    if (wkWebView) {
      rtls_swizzle(wkWebView, @selector(initWithFrame:configuration:), (IMP)rtls_initWithFrameConfiguration, &g_origInitWithFrameConfiguration);
    }
  }
}
