/*
 * RTL Smart - Linux WebKitGTK hook
 * --------------------------------
 * Loaded into a Pake (Tauri / wry) application through LD_PRELOAD.
 *
 * wry creates every WebView with a fresh WebKitUserContentManager
 * (webkit_user_content_manager_new) and registers its own initialization
 * scripts on it. This hook intercepts that constructor and registers the RTL
 * Smart engine as a WebKitUserScript injected at document start in all frames
 * (main page, iframes, popups).
 *
 * The hook does not link against WebKit at build time: the WebKit symbols are
 * resolved at runtime with dlsym(RTLD_NEXT, ...), so it builds with only a C
 * compiler and works with both webkit2gtk-4.0 and webkit2gtk-4.1.
 *
 * Runtime layout (default ~/.local/share/rtl-smart):
 *   engine/rtl-engine.js   injected engine
 *   config.json            optional engine configuration
 *   logs/hook.log          written only when RTL_SMART_DEBUG is set
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <limits.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct _WebKitUserContentManager WebKitUserContentManager;
typedef struct _WebKitUserScript WebKitUserScript;

typedef WebKitUserContentManager *(*ucm_new_fn)(void);
typedef void (*ucm_add_script_fn)(WebKitUserContentManager *manager, WebKitUserScript *script);
typedef WebKitUserScript *(*user_script_new_fn)(const char *source,
                                                int injected_frames,
                                                int injection_time,
                                                const char *const *allow_list,
                                                const char *const *block_list);
typedef void (*object_unref_fn)(void *object);

/* Values from WebKitUserContentInjectedFrames / WebKitUserScriptInjectionTime */
#define RTLS_INJECT_ALL_FRAMES 0
#define RTLS_INJECT_AT_DOCUMENT_START 0

static ucm_new_fn real_ucm_new = NULL;
static ucm_add_script_fn real_ucm_add_script = NULL;
static user_script_new_fn real_user_script_new = NULL;
static object_unref_fn real_object_unref = NULL;
static pthread_once_t g_init_once = PTHREAD_ONCE_INIT;
static char *g_source = NULL;
static int g_debug = 0;

static void rtls_home(char *out, size_t out_sz) {
    const char *env_home = getenv("RTL_SMART_HOME");
    if (env_home && *env_home) {
        snprintf(out, out_sz, "%s", env_home);
        return;
    }
    const char *xdg = getenv("XDG_DATA_HOME");
    if (xdg && *xdg) {
        snprintf(out, out_sz, "%s/rtl-smart", xdg);
        return;
    }
    const char *home = getenv("HOME");
    snprintf(out, out_sz, "%s/.local/share/rtl-smart", (home && *home) ? home : ".");
}

static void rtls_debug_log(const char *msg) {
    if (!g_debug) return;
    char home[PATH_MAX];
    char path[PATH_MAX];
    rtls_home(home, sizeof(home));
    snprintf(path, sizeof(path), "%s/logs/hook.log", home);
    FILE *f = fopen(path, "a");
    if (f) {
        fprintf(f, "[rtl-smart-hook] %s\n", msg);
        fclose(f);
    }
}

static char *rtls_read_file(const char *path, size_t *out_len) {
    FILE *f = fopen(path, "rb");
    long sz;
    char *buf;
    size_t n;
    if (!f) return NULL;
    if (fseek(f, 0, SEEK_END) != 0) {
        fclose(f);
        return NULL;
    }
    sz = ftell(f);
    if (sz < 0 || sz > 16 * 1024 * 1024) {
        fclose(f);
        return NULL;
    }
    rewind(f);
    buf = (char *)malloc((size_t)sz + 1);
    if (!buf) {
        fclose(f);
        return NULL;
    }
    n = fread(buf, 1, (size_t)sz, f);
    fclose(f);
    buf[n] = '\0';
    if (out_len) *out_len = n;
    return buf;
}

/* Resolve WebKit symbols and build the combined boot script once. */
static void rtls_load_engine(void) {
    char home[PATH_MAX];
    char engine_path[PATH_MAX];
    char config_path[PATH_MAX];
    char *engine = NULL;
    char *config = NULL;
    size_t engine_len = 0;
    size_t config_len = 0;
    const char *prefix = "window.__RTL_SMART_BOOT_CONFIG__=(";
    const char *suffix = ");\n";
    const char *tail = "\n//# sourceURL=rtl-smart-engine.js\n";
    int use_cfg = 0;
    size_t total;
    char *src;

    config_path[0] = '\0';
    g_debug = getenv("RTL_SMART_DEBUG") != NULL;
    real_ucm_add_script = (ucm_add_script_fn)dlsym(RTLD_NEXT, "webkit_user_content_manager_add_script");
    real_user_script_new = (user_script_new_fn)dlsym(RTLD_NEXT, "webkit_user_script_new");
    real_object_unref = (object_unref_fn)dlsym(RTLD_NEXT, "g_object_unref");
    if (!real_ucm_add_script || !real_user_script_new) {
        rtls_debug_log("WebKit symbols not found; hook inactive in this process");
        return;
    }

    rtls_home(home, sizeof(home));
    snprintf(engine_path, sizeof(engine_path), "%s/engine/rtl-engine.js", home);
    engine = rtls_read_file(engine_path, &engine_len);
    if (!engine) {
        /* fallback: <directory of this shared object>/engine/rtl-engine.js */
        Dl_info info;
        if (dladdr((void *)&rtls_load_engine, &info) && info.dli_fname) {
            char dir[PATH_MAX];
            char *slash;
            snprintf(dir, sizeof(dir), "%s", info.dli_fname);
            slash = strrchr(dir, '/');
            if (slash) {
                *slash = '\0';
                snprintf(engine_path, sizeof(engine_path), "%s/engine/rtl-engine.js", dir);
                engine = rtls_read_file(engine_path, &engine_len);
                snprintf(config_path, sizeof(config_path), "%s/config.json", dir);
            }
        }
    }
    if (!engine) {
        rtls_debug_log("engine/rtl-engine.js not found");
        return;
    }

    if (config_path[0] == '\0') {
        snprintf(config_path, sizeof(config_path), "%s/config.json", home);
    }
    config = rtls_read_file(config_path, &config_len);
    if (config) {
        char *p = config;
        while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n') p++;
        if (*p == '{') use_cfg = 1;
    }

    total = engine_len + strlen(tail) + 1;
    if (use_cfg) total += config_len + strlen(prefix) + strlen(suffix);
    src = (char *)malloc(total + 1);
    if (!src) {
        free(engine);
        free(config);
        return;
    }
    src[0] = '\0';
    if (use_cfg) {
        strcat(src, prefix);
        strcat(src, config);
        strcat(src, suffix);
    }
    strcat(src, engine);
    strcat(src, tail);
    g_source = src;
    free(engine);
    free(config);
    rtls_debug_log("engine loaded");
}

static void rtls_add_engine(WebKitUserContentManager *manager) {
    WebKitUserScript *script;
    pthread_once(&g_init_once, rtls_load_engine);
    if (!manager || !g_source || !real_ucm_add_script || !real_user_script_new) return;
    script = real_user_script_new(g_source,
                                  RTLS_INJECT_ALL_FRAMES,
                                  RTLS_INJECT_AT_DOCUMENT_START,
                                  NULL, NULL);
    if (!script) return;
    real_ucm_add_script(manager, script);
    if (real_object_unref) real_object_unref(script);
    rtls_debug_log("engine registered on WebKitUserContentManager");
}

/* Interposed WebKitGTK constructor used by wry / Tauri for every WebView. */
WebKitUserContentManager *webkit_user_content_manager_new(void) {
    WebKitUserContentManager *manager;
    if (!real_ucm_new) {
        real_ucm_new = (ucm_new_fn)dlsym(RTLD_NEXT, "webkit_user_content_manager_new");
        if (!real_ucm_new) return NULL;
    }
    manager = real_ucm_new();
    rtls_add_engine(manager);
    return manager;
}
