#if defined(_WIN32)
#include <windows.h>
#include <dwmapi.h>
#include <d3d12.h>
#include <dxgi1_4.h>
#include <psapi.h>
#include <shellapi.h>
#include <shellscalingapi.h>
#include <math.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

#ifndef WDA_EXCLUDEFROMCAPTURE
#define WDA_EXCLUDEFROMCAPTURE 0x00000011u
#endif
#ifndef WDA_NONE
#define WDA_NONE 0x00000000u
#endif
#ifndef DWMWA_USE_HOSTBACKDROPBRUSH
#define DWMWA_USE_HOSTBACKDROPBRUSH 17
#endif
#ifndef DWMWA_SYSTEMBACKDROP_TYPE
#define DWMWA_SYSTEMBACKDROP_TYPE 38
#endif
#ifndef DWMSBT_TRANSIENTWINDOW
#define DWMSBT_TRANSIENTWINDOW 3
#endif
#ifndef SPI_GETCLIENTAREAANIMATION
#define SPI_GETCLIENTAREAANIMATION 0x1042
#endif

// Standard COM / DXGI / D3D12 GUIDs defined locally to avoid initguid link collisions.
static const GUID kIID_IDXGIFactory4 = {
    0x1bc6ea02, 0xef36, 0x464f, { 0xbf, 0x0c, 0x21, 0xca, 0x39, 0xe5, 0x16, 0x8a }
};
static const GUID kIID_IDXGIAdapter1 = {
    0x29038f61, 0x3839, 0x4626, { 0x91, 0xfd, 0x08, 0x68, 0x79, 0x01, 0x1a, 0x05 }
};
static const GUID kIID_ID3D12Device = {
    0x189819f1, 0x1db6, 0x4b57, { 0xbe, 0x54, 0x18, 0x21, 0x33, 0x9b, 0x85, 0xf7 }
};

// Canonical C ABI structs (all 4-byte aligned, <= 64 bytes).
typedef struct {
    float pose_w;
    float pose_h;
    float pose_radius;
    float pose_opacity;
    uint32_t packed_meta;
    uint32_t bottleneck_pct;
    uint32_t reserved;
} ArahkanWinNotchFrameC;

typedef struct {
    int32_t x;
    int32_t y;
    uint32_t width;
    uint32_t height;
    int32_t edge_x;
    int32_t edge_y;
    uint32_t edge_w;
    uint32_t edge_h;
    uint32_t top_clearance_px;
    uint32_t flags;
} ArahkanWinPlacementC;

typedef struct {
    uint32_t remaining_pct;
    uint32_t health;
    uint32_t provider_off;
    uint32_t provider_len;
    uint32_t account_off;
    uint32_t account_len;
} ArahkanWinAccountC;

typedef struct {
    int32_t x;
    int32_t y;
    uint32_t width;
    uint32_t height;
    int32_t work_x;
    int32_t work_y;
    uint32_t work_w;
    uint32_t work_h;
    uint32_t scale_pct;
    uint32_t flags;
    uint32_t notch_width;
    uint32_t notch_height;
    uint32_t id_off;
    uint32_t id_len;
    uint32_t name_off;
    uint32_t name_len;
} ArahkanWinMonitorC;

typedef struct {
    uint32_t dark_mode;
    uint32_t reduced_motion;
    uint32_t reduced_transparency;
    uint32_t fullscreen_active;
    int32_t pointer_x;
    int32_t pointer_y;
    uint32_t screen_gen;
} ArahkanWinOsStateC;

typedef struct {
    uint32_t flags;
    uint32_t active_profile_off;
    uint32_t active_profile_len;
    uint32_t profile_count;
} ArahkanWinTrayMenuC;

typedef struct {
    uint32_t kind;
    uint32_t value;
    uint32_t text_len;
} ArahkanWinEventC;

typedef struct {
    uint32_t flags;
    uint32_t menu_items_count;
    uint32_t layout_count;
    uint32_t glass_tier;
    uint32_t autostart_enabled;
    uint32_t rss_kib;
} ArahkanWinSmokeReportC;

enum {
    ARAHKAN_EV_HOVER_ENTER = 1,
    ARAHKAN_EV_HOVER_LEAVE = 2,
    ARAHKAN_EV_EDGE_REVEAL_ENTER = 3,
    ARAHKAN_EV_CLICK_TOGGLE = 4,
    ARAHKAN_EV_OUTSIDE_CLICK = 5,
    ARAHKAN_EV_TRAY_OPEN_DASHBOARD = 10,
    ARAHKAN_EV_TRAY_TOGGLE_NOTCH = 11,
    ARAHKAN_EV_TRAY_SWITCH_PROFILE = 12,
    ARAHKAN_EV_TRAY_TOGGLE_PRIVACY = 13,
    ARAHKAN_EV_TRAY_TOGGLE_AUTO_HIDE = 14,
    ARAHKAN_EV_TRAY_SYNC_QUOTAS = 15,
    ARAHKAN_EV_TRAY_TOGGLE_PAUSED = 16,
    ARAHKAN_EV_TRAY_QUIT = 17,
};

enum {
    ARAHKAN_STATE_COLLAPSED = 0,
    ARAHKAN_STATE_EXPANDED = 1,
    ARAHKAN_STATE_AUTO_HIDDEN = 2,
    ARAHKAN_STATE_HIDDEN_FULLSCREEN = 3,
};

enum {
    ARAHKAN_LAYOUT_DYNAMIC_ISLAND = 0,
    ARAHKAN_LAYOUT_SPLIT_WING = 1,
    ARAHKAN_LAYOUT_RADIAL_POD = 2,
};

enum {
    ARAHKAN_MATERIAL_GLASS_LIVE = 0,
    ARAHKAN_MATERIAL_GLASS_SUBTLE = 1,
    ARAHKAN_MATERIAL_SOLID = 2,
};

enum {
    ARAHKAN_GLASS_TIER_LIVE = 0,
    ARAHKAN_GLASS_TIER_WALLPAPER = 1,
    ARAHKAN_GLASS_TIER_SOLID = 2,
};

enum {
    ARAHKAN_PLACE_SEATED_OVER_NOTCH = (1u << 0),
    ARAHKAN_PLACE_HAS_EDGE_SENSOR = (1u << 1),
};

enum {
    ARAHKAN_META_DARK = (1u << 16),
    ARAHKAN_META_SCREEN_CAPTURE_EXCLUDED = (1u << 18),
    ARAHKAN_META_PRIVACY_REDACTED = (1u << 19),
    ARAHKAN_META_STALE = (1u << 20),
    ARAHKAN_META_PAUSED = (1u << 21),
};

enum {
    ARAHKAN_TRAY_DASHBOARD_OPEN = (1u << 0),
    ARAHKAN_TRAY_PRIVACY_MODE = (1u << 1),
    ARAHKAN_TRAY_AUTO_HIDE = (1u << 2),
    ARAHKAN_TRAY_PAUSED = (1u << 3),
    ARAHKAN_TRAY_MANAGES_DAEMON = (1u << 4),
};

enum {
    ARAHKAN_MON_PRIMARY = (1u << 0),
    ARAHKAN_MON_HAS_NOTCH = (1u << 1),
};

enum {
    ARAHKAN_WIN_SMOKE_SHOW_CREATED = (1u << 0),
    ARAHKAN_WIN_SMOKE_INPUT_CREATED = (1u << 1),
    ARAHKAN_WIN_SMOKE_TRANSPARENT_OK = (1u << 2),
    ARAHKAN_WIN_SMOKE_NOACTIVATE_OK = (1u << 3),
    ARAHKAN_WIN_SMOKE_RGN_OK = (1u << 4),
    ARAHKAN_WIN_SMOKE_BACKDROP_OK = (1u << 5),
    ARAHKAN_WIN_SMOKE_D3D12_WARP_OK = (1u << 6),
    ARAHKAN_WIN_SMOKE_SHARING_NONE_OK = (1u << 7),
    ARAHKAN_WIN_SMOKE_ALL_LAYOUTS_OK = (1u << 8),
    ARAHKAN_WIN_SMOKE_RSS_BOUNDED_OK = (1u << 9),
    ARAHKAN_WIN_SMOKE_AUTOSTART_QUERIED = (1u << 10),
    ARAHKAN_WIN_SMOKE_PROPSET_OK = (1u << 11),
};

enum {
    ARAHKAN_MENU_OPEN_DASHBOARD = 1001,
    ARAHKAN_MENU_TOGGLE_NOTCH = 1002,
    ARAHKAN_MENU_TOGGLE_PRIVACY = 1003,
    ARAHKAN_MENU_TOGGLE_AUTO_HIDE = 1004,
    ARAHKAN_MENU_SYNC_QUOTAS = 1005,
    ARAHKAN_MENU_TOGGLE_PAUSED = 1006,
    ARAHKAN_MENU_QUIT = 1007,
    ARAHKAN_MENU_PROFILE_BASE = 2000,
    ARAHKAN_WM_TRAYICON = (WM_APP + 42),
};

#define ARAHKAN_EVENT_CAP 64
#define ARAHKAN_MAX_SLOTS 8
#define ARAHKAN_MAX_PROFILES 16
#define ARAHKAN_MAX_ACCOUNTS 4
#define ARAHKAN_ENVELOPE_W 640
#define ARAHKAN_ENVELOPE_H 340

static volatile LONG g_win_screen_gen = 0;
static ATOM g_show_class = 0;
static ATOM g_input_class = 0;
static ATOM g_edge_class = 0;

// 5-scalar CompositionPropertySet mirror driven alongside WinRT composition.
typedef struct {
    float px;
    float py;
    float w;
    float h;
    float radius;
    float opacity;
} ArahkanPropSet5;

typedef struct {
    uint32_t kind;
    uint32_t value;
    char text[128];
} WinQueuedEvent;

typedef struct {
    HWND show_hwnd;
    HWND input_hwnd;
    HWND edge_hwnd;
    int32_t env_x;
    int32_t env_y;
    int32_t env_w;
    int32_t env_h;
    RECT pill_rect;
    BOOL tracking_hover;
    ArahkanPropSet5 props;
    uint32_t glass_tier;
} ArahkanWinSlot;

typedef struct {
    CRITICAL_SECTION lock;
    BOOL lock_init;
    WinQueuedEvent queue[ARAHKAN_EVENT_CAP];
    uint32_t q_head;
    uint32_t q_count;
    ArahkanWinSlot slots[ARAHKAN_MAX_SLOTS];
    size_t slot_count;
    BOOL tray_added;
    NOTIFYICONDATAW nid;
    HMENU menu;
    char profiles[ARAHKAN_MAX_PROFILES][64];
    uint32_t profile_count;
    uint32_t tray_flags;
    char active_profile[64];
    BOOL com_init;
    BOOL winrt_available;
    BOOL backdrop_enabled;
    HMODULE combase_mod;
    HMODULE coremsg_mod;
} ArahkanWinShell;

typedef HRESULT (WINAPI *RoInitializeFn)(int initType);
typedef HRESULT (WINAPI *WindowsCreateStringReferenceFn)(
    const wchar_t *sourceString, uint32_t length, void *hstringHeader, void **string
);
typedef HRESULT (WINAPI *RoGetActivationFactoryFn)(void *activatableClassId, const GUID *iid, void **factory);

static void copy_utf8_to_wide(const uint8_t *src, size_t len, wchar_t *dst, size_t dst_cap) {
    if (!dst || dst_cap == 0) return;
    dst[0] = L'\0';
    if (!src || len == 0) return;
    int needed = MultiByteToWideChar(CP_UTF8, 0, (const char *)src, (int)len, dst, (int)(dst_cap - 1));
    if (needed >= 0) {
        dst[needed] = L'\0';
    }
}

static void win_push_event(ArahkanWinShell *sh, uint32_t kind, uint32_t value, const char *text) {
    if (!sh || !sh->lock_init) return;
    EnterCriticalSection(&sh->lock);
    uint32_t idx = (sh->q_head + sh->q_count) % ARAHKAN_EVENT_CAP;
    if (sh->q_count == ARAHKAN_EVENT_CAP) {
        sh->q_head = (sh->q_head + 1) % ARAHKAN_EVENT_CAP;
    } else {
        sh->q_count++;
    }
    sh->queue[idx].kind = kind;
    sh->queue[idx].value = value;
    sh->queue[idx].text[0] = '\0';
    if (text && text[0] != '\0') {
        size_t n = strlen(text);
        if (n >= sizeof(sh->queue[idx].text)) n = sizeof(sh->queue[idx].text) - 1;
        memcpy(sh->queue[idx].text, text, n);
        sh->queue[idx].text[n] = '\0';
    }
    LeaveCriticalSection(&sh->lock);
}

static uint32_t read_hkcu_dword(const wchar_t *subkey, const wchar_t *value_name, uint32_t fallback) {
    DWORD val = 0;
    DWORD sz = sizeof(val);
    DWORD type = 0;
    if (RegGetValueW(HKEY_CURRENT_USER, subkey, value_name, RRF_RT_REG_DWORD, &type, &val, &sz) == ERROR_SUCCESS) {
        return (uint32_t)val;
    }
    return fallback;
}

static uint32_t get_process_rss_kib(void) {
    PROCESS_MEMORY_COUNTERS pmc;
    memset(&pmc, 0, sizeof(pmc));
    pmc.cb = sizeof(pmc);
    if (GetProcessMemoryInfo(GetCurrentProcess(), &pmc, sizeof(pmc))) {
        return (uint32_t)(pmc.WorkingSetSize / 1024u);
    }
    return 0u;
}

// Probes D3D12 WARP software adapter (prefer_warp) to keep background idle RSS low.
static bool probe_d3d12_warp(void) {
    IDXGIFactory4 *factory = NULL;
    IDXGIAdapter1 *warp = NULL;
    ID3D12Device *device = NULL;
    HRESULT hr = CreateDXGIFactory1(&kIID_IDXGIFactory4, (void **)&factory);
    if (FAILED(hr) || !factory) {
        return false;
    }
    hr = IDXGIFactory4_EnumWarpAdapter(factory, &kIID_IDXGIAdapter1, (void **)&warp);
    if (SUCCEEDED(hr) && warp) {
        hr = D3D12CreateDevice((IUnknown *)warp, D3D_FEATURE_LEVEL_11_0, &kIID_ID3D12Device, (void **)&device);
    }
    bool ok = SUCCEEDED(hr) && device != NULL;
    if (device) ID3D12Device_Release(device);
    if (warp) IDXGIAdapter1_Release(warp);
    IDXGIFactory4_Release(factory);
    return ok;
}

// Probes WinRT combase.dll and Windows.UI.Composition availability without C++/WinRT headers.
static void init_winrt_probe(ArahkanWinShell *sh) {
    if (!sh) return;
    if (!sh->combase_mod) {
        sh->combase_mod = LoadLibraryW(L"combase.dll");
    }
    if (!sh->coremsg_mod) {
        sh->coremsg_mod = LoadLibraryW(L"CoreMessaging.dll");
    }
    if (!sh->combase_mod) {
        sh->winrt_available = FALSE;
        return;
    }
    RoInitializeFn ro_init = (RoInitializeFn)(void *)GetProcAddress(sh->combase_mod, "RoInitialize");
    WindowsCreateStringReferenceFn mk_ref = (WindowsCreateStringReferenceFn)(void *)GetProcAddress(
        sh->combase_mod, "WindowsCreateStringReference"
    );
    RoGetActivationFactoryFn get_factory = (RoGetActivationFactoryFn)(void *)GetProcAddress(
        sh->combase_mod, "RoGetActivationFactory"
    );
    if (ro_init && !sh->com_init) {
        HRESULT hr = ro_init(1); // RO_INIT_MULTITHREADED or STA fallback
        if (SUCCEEDED(hr) || hr == S_FALSE || hr == (HRESULT)0x80010106L) {
            sh->com_init = TRUE;
        }
    }
    sh->winrt_available = (mk_ref != NULL && get_factory != NULL && sh->coremsg_mod != NULL);
}

static uint32_t apply_backdrop_tier(ArahkanWinShell *sh, HWND show_hwnd, uint32_t material) {
    if (material == ARAHKAN_MATERIAL_SOLID) {
        int none = 0;
        DwmSetWindowAttribute(show_hwnd, DWMWA_USE_HOSTBACKDROPBRUSH, &none, sizeof(none));
        return ARAHKAN_GLASS_TIER_SOLID;
    }
    int enable = 1;
    if (sh && sh->winrt_available) {
        HRESULT hr = DwmSetWindowAttribute(show_hwnd, DWMWA_USE_HOSTBACKDROPBRUSH, &enable, sizeof(enable));
        if (SUCCEEDED(hr)) {
            sh->backdrop_enabled = TRUE;
            return ARAHKAN_GLASS_TIER_LIVE;
        }
    }
    int transient = DWMSBT_TRANSIENTWINDOW;
    if (SUCCEEDED(DwmSetWindowAttribute(show_hwnd, DWMWA_SYSTEMBACKDROP_TYPE, &transient, sizeof(transient)))) {
        return ARAHKAN_GLASS_TIER_WALLPAPER;
    }
    return ARAHKAN_GLASS_TIER_SOLID;
}

static uint32_t parse_nul_profiles(const uint8_t *ptr, size_t len, char out[ARAHKAN_MAX_PROFILES][64]) {
    uint32_t count = 0;
    if (!ptr || len == 0) return 0;
    size_t start = 0;
    for (size_t i = 0; i <= len && count < ARAHKAN_MAX_PROFILES; i++) {
        if (i == len || ptr[i] == 0) {
            if (i > start) {
                size_t n = i - start;
                if (n >= 63) n = 63;
                memcpy(out[count], ptr + start, n);
                out[count][n] = '\0';
                count++;
            }
            start = i + 1;
        }
    }
    return count;
}

static HMENU build_win_menu(ArahkanWinShell *sh) {
    HMENU menu = CreatePopupMenu();
    if (!menu) return NULL;
    AppendMenuW(menu, MF_STRING, ARAHKAN_MENU_OPEN_DASHBOARD, L"Open Dashboard");
    AppendMenuW(menu, MF_STRING, ARAHKAN_MENU_TOGGLE_NOTCH, L"Toggle Notch Bar");

    HMENU sub = CreatePopupMenu();
    if (sub) {
        for (uint32_t i = 0; i < sh->profile_count; i++) {
            wchar_t wname[64];
            copy_utf8_to_wide((const uint8_t *)sh->profiles[i], strlen(sh->profiles[i]), wname, 64);
            UINT flags = MF_STRING;
            if (strcmp(sh->profiles[i], sh->active_profile) == 0) {
                flags |= MF_CHECKED;
            }
            AppendMenuW(sub, flags, (UINT_PTR)(ARAHKAN_MENU_PROFILE_BASE + i), wname);
        }
        AppendMenuW(menu, MF_POPUP, (UINT_PTR)sub, L"Route Profile");
    }

    AppendMenuW(menu, MF_SEPARATOR, 0, NULL);
    AppendMenuW(menu, MF_STRING | ((sh->tray_flags & ARAHKAN_TRAY_PRIVACY_MODE) ? MF_CHECKED : 0),
                ARAHKAN_MENU_TOGGLE_PRIVACY, L"Privacy Mode");
    AppendMenuW(menu, MF_STRING | ((sh->tray_flags & ARAHKAN_TRAY_AUTO_HIDE) ? MF_CHECKED : 0),
                ARAHKAN_MENU_TOGGLE_AUTO_HIDE, L"Auto-Hide Notch Bar");
    AppendMenuW(menu, MF_STRING, ARAHKAN_MENU_SYNC_QUOTAS, L"Sync Quotas");
    AppendMenuW(menu, MF_STRING, ARAHKAN_MENU_TOGGLE_PAUSED,
                (sh->tray_flags & ARAHKAN_TRAY_PAUSED) ? L"Resume Live Updates" : L"Pause Live Updates");
    AppendMenuW(menu, MF_SEPARATOR, 0, NULL);
    AppendMenuW(menu, MF_STRING, ARAHKAN_MENU_QUIT,
                (sh->tray_flags & ARAHKAN_TRAY_MANAGES_DAEMON) ? L"Quit Arahkan & Stop Gateway" : L"Quit Arahkan");
    return menu;
}

static void show_context_menu(ArahkanWinShell *sh, HWND owner) {
    if (!sh) return;
    if (sh->menu) {
        DestroyMenu(sh->menu);
        sh->menu = NULL;
    }
    sh->menu = build_win_menu(sh);
    if (!sh->menu) return;
    POINT pt;
    GetCursorPos(&pt);
    SetForegroundWindow(owner);
    UINT cmd = TrackPopupMenuEx(sh->menu, TPM_RETURNCMD | TPM_NONOTIFY | TPM_RIGHTBUTTON, pt.x, pt.y, owner, NULL);
    if (cmd == ARAHKAN_MENU_OPEN_DASHBOARD) {
        win_push_event(sh, ARAHKAN_EV_TRAY_OPEN_DASHBOARD, 0, NULL);
    } else if (cmd == ARAHKAN_MENU_TOGGLE_NOTCH) {
        win_push_event(sh, ARAHKAN_EV_TRAY_TOGGLE_NOTCH, 0, NULL);
    } else if (cmd == ARAHKAN_MENU_TOGGLE_PRIVACY) {
        win_push_event(sh, ARAHKAN_EV_TRAY_TOGGLE_PRIVACY, 0, NULL);
    } else if (cmd == ARAHKAN_MENU_TOGGLE_AUTO_HIDE) {
        win_push_event(sh, ARAHKAN_EV_TRAY_TOGGLE_AUTO_HIDE, 0, NULL);
    } else if (cmd == ARAHKAN_MENU_SYNC_QUOTAS) {
        win_push_event(sh, ARAHKAN_EV_TRAY_SYNC_QUOTAS, 0, NULL);
    } else if (cmd == ARAHKAN_MENU_TOGGLE_PAUSED) {
        win_push_event(sh, ARAHKAN_EV_TRAY_TOGGLE_PAUSED, 0, NULL);
    } else if (cmd == ARAHKAN_MENU_QUIT) {
        win_push_event(sh, ARAHKAN_EV_TRAY_QUIT, 0, NULL);
    } else if (cmd >= ARAHKAN_MENU_PROFILE_BASE && cmd < ARAHKAN_MENU_PROFILE_BASE + sh->profile_count) {
        uint32_t pi = cmd - ARAHKAN_MENU_PROFILE_BASE;
        win_push_event(sh, ARAHKAN_EV_TRAY_SWITCH_PROFILE, 0, sh->profiles[pi]);
    }
}

static void render_pill_layered(
    HWND show_hwnd,
    int32_t env_x,
    int32_t env_y,
    int32_t env_w,
    int32_t env_h,
    const RECT *pill,
    float radius,
    float opacity,
    uint32_t state,
    uint32_t layout,
    uint32_t material,
    bool dark,
    bool privacy_redacted,
    bool stale,
    bool paused,
    uint32_t health,
    uint32_t bottleneck_pct,
    const char *profile_text
) {
    if (!show_hwnd || !pill || env_w <= 0 || env_h <= 0) return;
    HDC screen_dc = GetDC(NULL);
    HDC mem_dc = CreateCompatibleDC(screen_dc);
    BITMAPINFO bmi;
    memset(&bmi, 0, sizeof(bmi));
    bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    bmi.bmiHeader.biWidth = env_w;
    bmi.bmiHeader.biHeight = -env_h; // top-down
    bmi.bmiHeader.biPlanes = 1;
    bmi.bmiHeader.biBitCount = 32;
    bmi.bmiHeader.biCompression = BI_RGB;
    void *bits = NULL;
    HBITMAP bmp = CreateDIBSection(mem_dc, &bmi, DIB_RGB_COLORS, &bits, NULL, 0);
    if (!bmp || !bits) {
        if (bmp) DeleteObject(bmp);
        DeleteDC(mem_dc);
        ReleaseDC(NULL, screen_dc);
        return;
    }
    HGDIOBJ old_bmp = SelectObject(mem_dc, bmp);
    memset(bits, 0, (size_t)env_w * (size_t)env_h * 4u);

    // Draw rounded pill background & 1 px Fresnel rim in premultiplied BGRA.
    int32_t px0 = pill->left;
    int32_t py0 = pill->top;
    int32_t px1 = pill->right;
    int32_t py1 = pill->bottom;
    float pw = (float)(px1 - px0);
    float ph = (float)(py1 - py0);
    float r = radius;
    if (r > pw * 0.5f) r = pw * 0.5f;
    if (r > ph * 0.5f) r = ph * 0.5f;
    if (r < 0.0f) r = 0.0f;

    float base_alpha = (material == ARAHKAN_MATERIAL_SOLID) ? 1.0f
        : ((material == ARAHKAN_MATERIAL_GLASS_SUBTLE) ? 0.52f : (dark ? 0.74f : 0.78f));
    float final_alpha = base_alpha * opacity;
    if (final_alpha < 0.0f) final_alpha = 0.0f;
    if (final_alpha > 1.0f) final_alpha = 1.0f;

    uint32_t bg_r = dark ? 11u : 248u;
    uint32_t bg_g = dark ? 17u : 250u;
    uint32_t bg_b = dark ? 32u : 252u;
    uint32_t rim_r = dark ? 255u : 15u;
    uint32_t rim_g = dark ? 255u : 23u;
    uint32_t rim_b = dark ? 255u : 42u;
    float rim_a = (dark ? 0.22f : 0.16f) * opacity;

    // Prototype #13 status dot colors (redacted to slate in Privacy Mode).
    uint32_t dot_rgb = privacy_redacted
        ? (dark ? 0x94A3B8u : 0x475569u)
        : (health == 0 ? (dark ? 0x34D399u : 0x047857u)
        : (health == 1 ? (dark ? 0xFBBF24u : 0xB45309u)
        : (health == 2 ? (dark ? 0xFB7185u : 0xBE123Cu)
        : (dark ? 0x94A3B8u : 0x475569u))));

    uint32_t *pixels = (uint32_t *)bits;
    int32_t y_lo = py0 < 0 ? 0 : py0;
    int32_t y_hi = py1 > env_h ? env_h : py1;
    int32_t x_lo = px0 < 0 ? 0 : px0;
    int32_t x_hi = px1 > env_w ? env_w : px1;
    float cx = (float)px0 + pw * 0.5f;
    float cy = (float)py0 + ph * 0.5f;
    float hx = pw * 0.5f - r;
    float hy = ph * 0.5f - r;

    for (int32_t y = y_lo; y < y_hi; y++) {
        float dy = (float)y + 0.5f - cy;
        float ay = (dy < 0.0f ? -dy : dy) - hy;
        if (ay < 0.0f) ay = 0.0f;
        for (int32_t x = x_lo; x < x_hi; x++) {
            float dx = (float)x + 0.5f - cx;
            float ax = (dx < 0.0f ? -dx : dx) - hx;
            if (ax < 0.0f) ax = 0.0f;
            float dist = (float)sqrt((double)(ax * ax + ay * ay)) - r;
            if (dist <= 0.0f) {
                bool is_rim = (dist > -1.25f);
                float a = is_rim ? (rim_a > final_alpha ? rim_a : final_alpha) : final_alpha;
                uint32_t rr = is_rim ? (uint32_t)(bg_r * (1.0f - rim_a) + rim_r * rim_a) : bg_r;
                uint32_t gg = is_rim ? (uint32_t)(bg_g * (1.0f - rim_a) + rim_g * rim_a) : bg_g;
                uint32_t bb = is_rim ? (uint32_t)(bg_b * (1.0f - rim_a) + rim_b * rim_a) : bg_b;
                uint32_t ia = (uint32_t)(a * 255.0f + 0.5f);
                uint32_t pr = (rr * ia) / 255u;
                uint32_t pg = (gg * ia) / 255u;
                uint32_t pb = (bb * ia) / 255u;
                pixels[(size_t)y * (size_t)env_w + (size_t)x] = (ia << 24) | (pr << 16) | (pg << 8) | pb;
            }
        }
    }

    // Minimal GDI text & status indicator with layout-specific label and Privacy redaction.
    SetBkMode(mem_dc, TRANSPARENT);
    SetTextColor(mem_dc, dark ? RGB(241, 245, 249) : RGB(15, 23, 42));
    wchar_t label[128];
    const char *safe_prof = privacy_redacted ? "Private" : (profile_text && profile_text[0] ? profile_text : "balanced");
    if (state == ARAHKAN_STATE_EXPANDED) {
        const char *title = (layout == ARAHKAN_LAYOUT_SPLIT_WING) ? "Telemetry Split Wing"
            : ((layout == ARAHKAN_LAYOUT_RADIAL_POD) ? "Radial Ring Pod" : "Arahkan Notch");
        char buf[128];
        if (privacy_redacted) {
            snprintf(buf, sizeof(buf), "%s  PRIVATE", title);
        } else if (paused) {
            snprintf(buf, sizeof(buf), "%s  PAUSED", title);
        } else if (stale) {
            snprintf(buf, sizeof(buf), "%s  --", title);
        } else {
            snprintf(buf, sizeof(buf), "%s  %u%%", title, bottleneck_pct);
        }
        copy_utf8_to_wide((const uint8_t *)buf, strlen(buf), label, 128);
        RECT tr = { px0 + 16, py0 + 12, px1 - 16, py0 + 36 };
        DrawTextW(mem_dc, label, -1, &tr, DT_LEFT | DT_VCENTER | DT_SINGLELINE);
    } else {
        char buf[128];
        if (privacy_redacted) {
            snprintf(buf, sizeof(buf), "Private  --");
        } else if (paused) {
            snprintf(buf, sizeof(buf), "Paused  %u%%", bottleneck_pct);
        } else if (stale) {
            snprintf(buf, sizeof(buf), "%s  --", safe_prof);
        } else {
            snprintf(buf, sizeof(buf), "%s  %u%%", safe_prof, bottleneck_pct);
        }
        copy_utf8_to_wide((const uint8_t *)buf, strlen(buf), label, 128);
        RECT tr = { px0 + 26, py0, px1 - 12, py1 };
        DrawTextW(mem_dc, label, -1, &tr, DT_LEFT | DT_VCENTER | DT_SINGLELINE);
    }
    // Paint status dot inside the premultiplied DIB so alpha stays valid.
    int32_t dot_cx = px0 + 14;
    int32_t dot_cy = (state == ARAHKAN_STATE_EXPANDED) ? (py0 + 24) : (int32_t)((py0 + py1) / 2);
    uint32_t dr = (dot_rgb >> 16) & 0xFFu;
    uint32_t dg = (dot_rgb >> 8) & 0xFFu;
    uint32_t db = dot_rgb & 0xFFu;
    for (int32_t y = dot_cy - 4; y <= dot_cy + 4; y++) {
        if (y < 0 || y >= env_h) continue;
        for (int32_t x = dot_cx - 4; x <= dot_cx + 4; x++) {
            if (x < 0 || x >= env_w) continue;
            int32_t dx = x - dot_cx;
            int32_t dy = y - dot_cy;
            if (dx * dx + dy * dy <= 16) {
                uint32_t ia = (uint32_t)(opacity * 255.0f + 0.5f);
                uint32_t pr = (dr * ia) / 255u;
                uint32_t pg = (dg * ia) / 255u;
                uint32_t pb = (db * ia) / 255u;
                pixels[(size_t)y * (size_t)env_w + (size_t)x] = (ia << 24) | (pr << 16) | (pg << 8) | pb;
            }
        }
    }

    POINT dst_pt = { env_x, env_y };
    SIZE dst_sz = { env_w, env_h };
    POINT src_pt = { 0, 0 };
    BLENDFUNCTION bf;
    bf.BlendOp = AC_SRC_OVER;
    bf.BlendFlags = 0;
    bf.SourceConstantAlpha = 255;
    bf.AlphaFormat = AC_SRC_ALPHA;
    UpdateLayeredWindow(show_hwnd, screen_dc, &dst_pt, &dst_sz, mem_dc, &src_pt, 0, &bf, ULW_ALPHA);

    SelectObject(mem_dc, old_bmp);
    DeleteObject(bmp);
    DeleteDC(mem_dc);
    ReleaseDC(NULL, screen_dc);
}

static LRESULT CALLBACK show_wnd_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    if (msg == WM_DISPLAYCHANGE) {
        InterlockedIncrement(&g_win_screen_gen);
        return 0;
    }
    if (msg == WM_MOUSEACTIVATE) {
        return MA_NOACTIVATE;
    }
    return DefWindowProcW(hwnd, msg, wp, lp);
}

static LRESULT CALLBACK input_wnd_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    ArahkanWinShell *sh = (ArahkanWinShell *)(uintptr_t)GetWindowLongPtrW(hwnd, GWLP_USERDATA);
    switch (msg) {
        case WM_MOUSEACTIVATE:
            return MA_NOACTIVATE;
        case WM_DISPLAYCHANGE:
            InterlockedIncrement(&g_win_screen_gen);
            return 0;
        case WM_MOUSEMOVE:
            if (sh) {
                for (size_t i = 0; i < sh->slot_count; i++) {
                    if (sh->slots[i].input_hwnd == hwnd && !sh->slots[i].tracking_hover) {
                        sh->slots[i].tracking_hover = TRUE;
                        TRACKMOUSEEVENT tme = { sizeof(tme), TME_LEAVE, hwnd, 0 };
                        TrackMouseEvent(&tme);
                        win_push_event(sh, ARAHKAN_EV_HOVER_ENTER, 0, NULL);
                    }
                }
            }
            return 0;
        case WM_MOUSELEAVE:
            if (sh) {
                for (size_t i = 0; i < sh->slot_count; i++) {
                    if (sh->slots[i].input_hwnd == hwnd) {
                        sh->slots[i].tracking_hover = FALSE;
                    }
                }
                win_push_event(sh, ARAHKAN_EV_HOVER_LEAVE, 0, NULL);
            }
            return 0;
        case WM_LBUTTONUP:
            if (sh) win_push_event(sh, ARAHKAN_EV_CLICK_TOGGLE, 0, NULL);
            return 0;
        case WM_RBUTTONUP:
            if (sh) show_context_menu(sh, hwnd);
            return 0;
        case ARAHKAN_WM_TRAYICON:
            if (sh) {
                if (lp == WM_LBUTTONUP) {
                    win_push_event(sh, ARAHKAN_EV_TRAY_OPEN_DASHBOARD, 0, NULL);
                } else if (lp == WM_RBUTTONUP || lp == WM_CONTEXTMENU) {
                    show_context_menu(sh, hwnd);
                }
            }
            return 0;
        default:
            return DefWindowProcW(hwnd, msg, wp, lp);
    }
}

static LRESULT CALLBACK edge_wnd_proc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    ArahkanWinShell *sh = (ArahkanWinShell *)(uintptr_t)GetWindowLongPtrW(hwnd, GWLP_USERDATA);
    switch (msg) {
        case WM_MOUSEACTIVATE:
            return MA_NOACTIVATE;
        case WM_MOUSEMOVE:
            if (sh) win_push_event(sh, ARAHKAN_EV_EDGE_REVEAL_ENTER, 0, NULL);
            return 0;
        default:
            return DefWindowProcW(hwnd, msg, wp, lp);
    }
}

static void register_window_classes(HINSTANCE hinst) {
    if (!g_show_class) {
        WNDCLASSEXW wc;
        memset(&wc, 0, sizeof(wc));
        wc.cbSize = sizeof(wc);
        wc.lpfnWndProc = show_wnd_proc;
        wc.hInstance = hinst;
        wc.lpszClassName = L"ArahkanNotchShow";
        g_show_class = RegisterClassExW(&wc);
    }
    if (!g_input_class) {
        WNDCLASSEXW wc;
        memset(&wc, 0, sizeof(wc));
        wc.cbSize = sizeof(wc);
        wc.lpfnWndProc = input_wnd_proc;
        wc.hInstance = hinst;
        wc.lpszClassName = L"ArahkanNotchInput";
        g_input_class = RegisterClassExW(&wc);
    }
    if (!g_edge_class) {
        WNDCLASSEXW wc;
        memset(&wc, 0, sizeof(wc));
        wc.cbSize = sizeof(wc);
        wc.lpfnWndProc = edge_wnd_proc;
        wc.hInstance = hinst;
        wc.lpszClassName = L"ArahkanNotchEdge";
        g_edge_class = RegisterClassExW(&wc);
    }
}

static ArahkanWinSlot *ensure_slot(ArahkanWinShell *sh, size_t index) {
    if (!sh || index >= ARAHKAN_MAX_SLOTS) return NULL;
    if (index < sh->slot_count) {
        return &sh->slots[index];
    }
    HINSTANCE hinst = GetModuleHandleW(NULL);
    register_window_classes(hinst);
    while (sh->slot_count <= index) {
        ArahkanWinSlot *slot = &sh->slots[sh->slot_count];
        memset(slot, 0, sizeof(*slot));
        slot->show_hwnd = CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST,
            L"ArahkanNotchShow", L"", WS_POPUP,
            0, 0, ARAHKAN_ENVELOPE_W, ARAHKAN_ENVELOPE_H,
            NULL, NULL, hinst, NULL
        );
        slot->input_hwnd = CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST,
            L"ArahkanNotchInput", L"", WS_POPUP,
            0, 0, 236, 34,
            NULL, NULL, hinst, NULL
        );
        slot->edge_hwnd = CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST,
            L"ArahkanNotchEdge", L"", WS_POPUP,
            0, 0, 236, 2,
            NULL, NULL, hinst, NULL
        );
        if (!slot->show_hwnd || !slot->input_hwnd) {
            if (slot->show_hwnd) DestroyWindow(slot->show_hwnd);
            if (slot->input_hwnd) DestroyWindow(slot->input_hwnd);
            if (slot->edge_hwnd) DestroyWindow(slot->edge_hwnd);
            memset(slot, 0, sizeof(*slot));
            return NULL;
        }
        SetWindowLongPtrW(slot->show_hwnd, GWLP_USERDATA, (LONG_PTR)(uintptr_t)sh);
        SetWindowLongPtrW(slot->input_hwnd, GWLP_USERDATA, (LONG_PTR)(uintptr_t)sh);
        if (slot->edge_hwnd) {
            SetWindowLongPtrW(slot->edge_hwnd, GWLP_USERDATA, (LONG_PTR)(uintptr_t)sh);
        }
        sh->slot_count++;
    }
    return &sh->slots[index];
}

uint32_t arahkan_win_shell_is_supported(void) {
    return 1u;
}

uint64_t arahkan_win_shell_create(void) {
    ArahkanWinShell *sh = (ArahkanWinShell *)calloc(1, sizeof(ArahkanWinShell));
    if (!sh) return 0;
    InitializeCriticalSection(&sh->lock);
    sh->lock_init = TRUE;
    init_winrt_probe(sh);
    return (uint64_t)(uintptr_t)sh;
}

void arahkan_win_shell_destroy(uint64_t handle) {
    if (handle == 0) return;
    ArahkanWinShell *sh = (ArahkanWinShell *)(uintptr_t)handle;
    if (sh->tray_added) {
        Shell_NotifyIconW(NIM_DELETE, &sh->nid);
        sh->tray_added = FALSE;
    }
    if (sh->menu) {
        DestroyMenu(sh->menu);
        sh->menu = NULL;
    }
    for (size_t i = 0; i < sh->slot_count; i++) {
        if (sh->slots[i].edge_hwnd) DestroyWindow(sh->slots[i].edge_hwnd);
        if (sh->slots[i].input_hwnd) DestroyWindow(sh->slots[i].input_hwnd);
        if (sh->slots[i].show_hwnd) DestroyWindow(sh->slots[i].show_hwnd);
    }
    sh->slot_count = 0;
    if (sh->combase_mod) {
        FreeLibrary(sh->combase_mod);
        sh->combase_mod = NULL;
    }
    if (sh->coremsg_mod) {
        FreeLibrary(sh->coremsg_mod);
        sh->coremsg_mod = NULL;
    }
    if (sh->lock_init) {
        DeleteCriticalSection(&sh->lock);
        sh->lock_init = FALSE;
    }
    free(sh);
}

int32_t arahkan_win_shell_apply_frame(
    uint64_t handle,
    const ArahkanWinNotchFrameC *frame,
    const ArahkanWinPlacementC *placements,
    size_t placements_len,
    const ArahkanWinAccountC *accounts,
    size_t accounts_len,
    const uint8_t *text_ptr,
    size_t text_len,
    const uint8_t *profile_ptr,
    size_t profile_len
) {
    (void)accounts;
    (void)accounts_len;
    (void)text_ptr;
    (void)text_len;
    if (handle == 0 || !frame) return -1;
    ArahkanWinShell *sh = (ArahkanWinShell *)(uintptr_t)handle;

    uint32_t meta = frame->packed_meta;
    uint32_t state = meta & 0xFu;
    uint32_t layout = (meta >> 4) & 0xFu;
    uint32_t material = (meta >> 8) & 0xFu;
    uint32_t health = (meta >> 12) & 0xFu;
    bool dark = (meta & ARAHKAN_META_DARK) != 0;
    bool capture_excl = (meta & ARAHKAN_META_SCREEN_CAPTURE_EXCLUDED) != 0;
    bool privacy_redacted = (meta & ARAHKAN_META_PRIVACY_REDACTED) != 0;
    bool stale = (meta & ARAHKAN_META_STALE) != 0;
    bool paused = (meta & ARAHKAN_META_PAUSED) != 0;

    char profile_buf[64];
    profile_buf[0] = '\0';
    if (profile_ptr && profile_len > 0) {
        size_t n = profile_len >= sizeof(profile_buf) ? sizeof(profile_buf) - 1 : profile_len;
        memcpy(profile_buf, profile_ptr, n);
        profile_buf[n] = '\0';
    }

    size_t count = placements_len > ARAHKAN_MAX_SLOTS ? ARAHKAN_MAX_SLOTS : placements_len;
    for (size_t i = 0; i < count; i++) {
        const ArahkanWinPlacementC *p = &placements[i];
        ArahkanWinSlot *slot = ensure_slot(sh, i);
        if (!slot) return -1;

        int32_t env_w = (int32_t)(p->width > ARAHKAN_ENVELOPE_W ? p->width : ARAHKAN_ENVELOPE_W);
        int32_t env_h = (int32_t)(p->height > ARAHKAN_ENVELOPE_H ? p->height : ARAHKAN_ENVELOPE_H);
        int32_t pill_w = (int32_t)(frame->pose_w > 0.0f ? frame->pose_w : (float)p->width);
        int32_t pill_h = (int32_t)(frame->pose_h > 0.0f ? frame->pose_h : (float)p->height);
        if (pill_w < 2) pill_w = 2;
        if (pill_h < 2) pill_h = 2;
        int32_t center_x = p->x + (int32_t)(p->width / 2);
        int32_t env_x = center_x - env_w / 2;
        int32_t env_y = p->y;
        int32_t pill_x = (env_w - pill_w) / 2;

        slot->env_x = env_x;
        slot->env_y = env_y;
        slot->env_w = env_w;
        slot->env_h = env_h;
        slot->pill_rect.left = pill_x;
        slot->pill_rect.top = 0;
        slot->pill_rect.right = pill_x + pill_w;
        slot->pill_rect.bottom = pill_h;
        slot->props.px = (float)pill_x;
        slot->props.py = 0.0f;
        slot->props.w = (float)pill_w;
        slot->props.h = (float)pill_h;
        slot->props.radius = frame->pose_radius;
        slot->props.opacity = frame->pose_opacity;

        slot->glass_tier = apply_backdrop_tier(sh, slot->show_hwnd, material);
        SetWindowDisplayAffinity(slot->show_hwnd, capture_excl ? WDA_EXCLUDEFROMCAPTURE : WDA_NONE);
        SetWindowDisplayAffinity(slot->input_hwnd, capture_excl ? WDA_EXCLUDEFROMCAPTURE : WDA_NONE);

        SetWindowPos(slot->show_hwnd, HWND_TOPMOST, env_x, env_y, env_w, env_h,
                     SWP_NOACTIVATE | SWP_NOOWNERZORDER);
        render_pill_layered(
            slot->show_hwnd, env_x, env_y, env_w, env_h, &slot->pill_rect,
            frame->pose_radius, frame->pose_opacity, state, layout, material,
            dark, privacy_redacted, stale, paused, health, frame->bottleneck_pct, profile_buf
        );

        int32_t rad_px = (int32_t)(frame->pose_radius * 2.0f);
        if (rad_px < 0) rad_px = 0;
        SetWindowPos(slot->input_hwnd, HWND_TOPMOST, env_x + pill_x, env_y, pill_w, pill_h,
                     SWP_NOACTIVATE | SWP_NOOWNERZORDER);
        HRGN rgn = CreateRoundRectRgn(0, 0, pill_w + 1, pill_h + 1, rad_px, rad_px);
        if (rgn) {
            SetWindowRgn(slot->input_hwnd, rgn, TRUE);
        }

        bool has_edge = (p->flags & ARAHKAN_PLACE_HAS_EDGE_SENSOR) != 0;
        if (state == ARAHKAN_STATE_HIDDEN_FULLSCREEN || state == ARAHKAN_STATE_AUTO_HIDDEN) {
            ShowWindow(slot->show_hwnd, SW_HIDE);
            ShowWindow(slot->input_hwnd, SW_HIDE);
        } else {
            ShowWindow(slot->show_hwnd, SW_SHOWNOACTIVATE);
            ShowWindow(slot->input_hwnd, SW_SHOWNOACTIVATE);
        }

        if (slot->edge_hwnd) {
            if (has_edge && state == ARAHKAN_STATE_AUTO_HIDDEN && p->edge_w > 0 && p->edge_h > 0) {
                SetWindowPos(slot->edge_hwnd, HWND_TOPMOST, p->edge_x, p->edge_y,
                             (int32_t)p->edge_w, (int32_t)p->edge_h, SWP_NOACTIVATE | SWP_NOOWNERZORDER);
                ShowWindow(slot->edge_hwnd, SW_SHOWNOACTIVATE);
            } else {
                ShowWindow(slot->edge_hwnd, SW_HIDE);
            }
        }
    }

    for (size_t i = count; i < sh->slot_count; i++) {
        ShowWindow(sh->slots[i].show_hwnd, SW_HIDE);
        ShowWindow(sh->slots[i].input_hwnd, SW_HIDE);
        if (sh->slots[i].edge_hwnd) ShowWindow(sh->slots[i].edge_hwnd, SW_HIDE);
    }
    return 0;
}

void arahkan_win_shell_hide_all(uint64_t handle) {
    if (handle == 0) return;
    ArahkanWinShell *sh = (ArahkanWinShell *)(uintptr_t)handle;
    for (size_t i = 0; i < sh->slot_count; i++) {
        ShowWindow(sh->slots[i].show_hwnd, SW_HIDE);
        ShowWindow(sh->slots[i].input_hwnd, SW_HIDE);
        if (sh->slots[i].edge_hwnd) ShowWindow(sh->slots[i].edge_hwnd, SW_HIDE);
    }
}

int32_t arahkan_win_shell_sync_tray(
    uint64_t handle,
    const ArahkanWinTrayMenuC *menu,
    const uint8_t *profiles_ptr,
    size_t profiles_len
) {
    if (handle == 0 || !menu) return -1;
    ArahkanWinShell *sh = (ArahkanWinShell *)(uintptr_t)handle;
    sh->tray_flags = menu->flags;
    sh->active_profile[0] = '\0';
    if (profiles_ptr && (size_t)menu->active_profile_off + (size_t)menu->active_profile_len <= profiles_len) {
        size_t n = menu->active_profile_len >= 63 ? 63 : menu->active_profile_len;
        memcpy(sh->active_profile, profiles_ptr + menu->active_profile_off, n);
        sh->active_profile[n] = '\0';
    }
    sh->profile_count = parse_nul_profiles(profiles_ptr, profiles_len, sh->profiles);

    ArahkanWinSlot *slot0 = ensure_slot(sh, 0);
    if (slot0 && slot0->input_hwnd && !sh->tray_added) {
        memset(&sh->nid, 0, sizeof(sh->nid));
        sh->nid.cbSize = sizeof(sh->nid);
        sh->nid.hWnd = slot0->input_hwnd;
        sh->nid.uID = 1u;
        sh->nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
        sh->nid.uCallbackMessage = ARAHKAN_WM_TRAYICON;
        sh->nid.hIcon = LoadIconW(NULL, IDI_APPLICATION);
        wcscpy_s(sh->nid.szTip, 128, L"Arahkan");
        if (Shell_NotifyIconW(NIM_ADD, &sh->nid)) {
            sh->tray_added = TRUE;
        }
    }
    return 0;
}

void arahkan_win_shell_show_notification(
    uint64_t handle,
    const uint8_t *title_ptr,
    size_t title_len,
    const uint8_t *body_ptr,
    size_t body_len
) {
    if (handle == 0) return;
    ArahkanWinShell *sh = (ArahkanWinShell *)(uintptr_t)handle;
    if (!sh->tray_added) return;
    sh->nid.uFlags = NIF_INFO;
    copy_utf8_to_wide(title_ptr, title_len, sh->nid.szInfoTitle, 64);
    copy_utf8_to_wide(body_ptr, body_len, sh->nid.szInfo, 256);
    Shell_NotifyIconW(NIM_MODIFY, &sh->nid);
}

uint32_t arahkan_win_shell_poll_event(
    uint64_t handle,
    ArahkanWinEventC *out_event,
    uint8_t *text_ptr,
    size_t text_cap
) {
    if (handle == 0 || !out_event) return 0;
    ArahkanWinShell *sh = (ArahkanWinShell *)(uintptr_t)handle;
    if (!sh->lock_init) return 0;
    uint32_t got = 0;
    EnterCriticalSection(&sh->lock);
    if (sh->q_count > 0) {
        WinQueuedEvent ev = sh->queue[sh->q_head];
        sh->q_head = (sh->q_head + 1) % ARAHKAN_EVENT_CAP;
        sh->q_count--;
        out_event->kind = ev.kind;
        out_event->value = ev.value;
        size_t n = strlen(ev.text);
        if (n > text_cap) n = text_cap;
        out_event->text_len = (uint32_t)n;
        if (n > 0 && text_ptr) memcpy(text_ptr, ev.text, n);
        got = 1;
    }
    LeaveCriticalSection(&sh->lock);
    return got;
}

typedef struct {
    ArahkanWinMonitorC *out;
    size_t cap;
    uint8_t *text;
    size_t text_cap;
    size_t text_off;
    uint32_t count;
} MonEnumCtx;

static BOOL CALLBACK enum_monitor_cb(HMONITOR hmon, HDC hdc, LPRECT rc, LPARAM lp) {
    (void)hdc;
    (void)rc;
    MonEnumCtx *ctx = (MonEnumCtx *)(uintptr_t)lp;
    if (!ctx || ctx->count >= ctx->cap) return FALSE;
    MONITORINFOEXW mi;
    memset(&mi, 0, sizeof(mi));
    mi.cbSize = sizeof(mi);
    if (!GetMonitorInfoW(hmon, (MONITORINFO *)&mi)) return TRUE;

    ArahkanWinMonitorC *m = &ctx->out[ctx->count];
    memset(m, 0, sizeof(*m));
    m->x = mi.rcMonitor.left;
    m->y = mi.rcMonitor.top;
    m->width = (uint32_t)(mi.rcMonitor.right - mi.rcMonitor.left);
    m->height = (uint32_t)(mi.rcMonitor.bottom - mi.rcMonitor.top);
    m->work_x = mi.rcWork.left;
    m->work_y = mi.rcWork.top;
    m->work_w = (uint32_t)(mi.rcWork.right - mi.rcWork.left);
    m->work_h = (uint32_t)(mi.rcWork.bottom - mi.rcWork.top);
    UINT dpi_x = 96;
    UINT dpi_y = 96;
    if (SUCCEEDED(GetDpiForMonitor(hmon, MDT_EFFECTIVE_DPI, &dpi_x, &dpi_y)) && dpi_x > 0) {
        m->scale_pct = (uint32_t)((dpi_x * 100u + 48u) / 96u);
    } else {
        m->scale_pct = 100u;
    }
    m->flags = (mi.dwFlags & MONITORINFOF_PRIMARY) ? ARAHKAN_MON_PRIMARY : 0u;

    char id_buf[64];
    int id_len = WideCharToMultiByte(CP_UTF8, 0, mi.szDevice, -1, id_buf, (int)sizeof(id_buf), NULL, NULL);
    if (id_len > 1 && ctx->text && ctx->text_off + (size_t)(id_len - 1) <= ctx->text_cap) {
        size_t n = (size_t)(id_len - 1);
        memcpy(ctx->text + ctx->text_off, id_buf, n);
        m->id_off = (uint32_t)ctx->text_off;
        m->id_len = (uint32_t)n;
        ctx->text_off += n;
    }
    ctx->count++;
    return TRUE;
}

uint32_t arahkan_win_shell_enumerate_monitors(
    ArahkanWinMonitorC *out_monitors,
    size_t monitors_cap,
    uint8_t *text_ptr,
    size_t text_cap
) {
    if (!out_monitors || monitors_cap == 0) return 0;
    MonEnumCtx ctx;
    memset(&ctx, 0, sizeof(ctx));
    ctx.out = out_monitors;
    ctx.cap = monitors_cap;
    ctx.text = text_ptr;
    ctx.text_cap = text_cap;
    EnumDisplayMonitors(NULL, NULL, enum_monitor_cb, (LPARAM)(uintptr_t)&ctx);
    return ctx.count;
}

static bool detect_win_fullscreen(void) {
    QUERY_USER_NOTIFICATION_STATE quns = QUNS_ACCEPTS_NOTIFICATIONS;
    if (SUCCEEDED(SHQueryUserNotificationState(&quns))) {
        if (quns == QUNS_BUSY || quns == QUNS_RUNNING_D3D_FULL_SCREEN || quns == QUNS_PRESENTATION_MODE) {
            return true;
        }
    }
    HWND fg = GetForegroundWindow();
    if (!fg || fg == GetDesktopWindow() || fg == GetShellWindow()) {
        return false;
    }
    RECT wr;
    if (!GetWindowRect(fg, &wr)) return false;
    HMONITOR hmon = MonitorFromWindow(fg, MONITOR_DEFAULTTONEAREST);
    if (!hmon) return false;
    MONITORINFO mi;
    memset(&mi, 0, sizeof(mi));
    mi.cbSize = sizeof(mi);
    if (!GetMonitorInfoW(hmon, &mi)) return false;
    bool covers_monitor = (wr.left <= mi.rcMonitor.left + 1)
        && (wr.top <= mi.rcMonitor.top + 1)
        && (wr.right >= mi.rcMonitor.right - 1)
        && (wr.bottom >= mi.rcMonitor.bottom - 1);
    bool beyond_work = (wr.bottom > mi.rcWork.bottom + 1) || (wr.top < mi.rcWork.top - 1);
    return covers_monitor && beyond_work;
}

void arahkan_win_shell_query_os_state(ArahkanWinOsStateC *out_state) {
    if (!out_state) return;
    memset(out_state, 0, sizeof(*out_state));
    uint32_t apps_light = read_hkcu_dword(
        L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
        L"AppsUseLightTheme",
        0u
    );
    uint32_t enable_trans = read_hkcu_dword(
        L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
        L"EnableTransparency",
        1u
    );
    BOOL animations = TRUE;
    SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, &animations, 0);
    POINT pt = { 0, 0 };
    GetCursorPos(&pt);

    out_state->dark_mode = apps_light == 0u ? 1u : 0u;
    out_state->reduced_motion = animations ? 0u : 1u;
    out_state->reduced_transparency = enable_trans == 0u ? 1u : 0u;
    out_state->fullscreen_active = detect_win_fullscreen() ? 1u : 0u;
    out_state->pointer_x = pt.x;
    out_state->pointer_y = pt.y;
    out_state->screen_gen = (uint32_t)InterlockedCompareExchange(&g_win_screen_gen, 0, 0);
}

int32_t arahkan_win_shell_get_autostart(void) {
    HKEY hkey = NULL;
    if (RegOpenKeyExW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Run", 0, KEY_READ, &hkey) != ERROR_SUCCESS) {
        return 0;
    }
    DWORD sz = 0;
    LSTATUS st = RegQueryValueExW(hkey, L"Arahkan", NULL, NULL, NULL, &sz);
    RegCloseKey(hkey);
    return (st == ERROR_SUCCESS && sz > 0) ? 1 : 0;
}

int32_t arahkan_win_shell_set_autostart(uint32_t enabled, const uint8_t *exe_ptr, size_t exe_len) {
    HKEY hkey = NULL;
    if (RegCreateKeyExW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Run",
                        0, NULL, 0, KEY_WRITE, NULL, &hkey, NULL) != ERROR_SUCCESS) {
        return -1;
    }
    LSTATUS st = ERROR_SUCCESS;
    if (enabled) {
        if (!exe_ptr || exe_len == 0) {
            RegCloseKey(hkey);
            return -1;
        }
        wchar_t wexe[512];
        copy_utf8_to_wide(exe_ptr, exe_len, wexe, 512);
        DWORD bytes = (DWORD)((wcslen(wexe) + 1) * sizeof(wchar_t));
        st = RegSetValueExW(hkey, L"Arahkan", 0, REG_SZ, (const BYTE *)wexe, bytes);
    } else {
        st = RegDeleteValueW(hkey, L"Arahkan");
        if (st == ERROR_FILE_NOT_FOUND) st = ERROR_SUCCESS;
    }
    RegCloseKey(hkey);
    return (st == ERROR_SUCCESS) ? 0 : -1;
}

int32_t arahkan_win_shell_smoke_test(ArahkanWinSmokeReportC *out_report) {
    if (!out_report) return -1;
    memset(out_report, 0, sizeof(*out_report));

    uint64_t handle = arahkan_win_shell_create();
    if (handle == 0) return -1;
    ArahkanWinShell *sh = (ArahkanWinShell *)(uintptr_t)handle;

    uint32_t flags = 0u;
    uint32_t layouts[3] = { ARAHKAN_LAYOUT_DYNAMIC_ISLAND, ARAHKAN_LAYOUT_SPLIT_WING, ARAHKAN_LAYOUT_RADIAL_POD };
    uint32_t layout_ok = 0u;
    bool rgn_ok = true;
    bool noact_ok = true;
    bool trans_ok = true;
    bool sharing_ok = true;
    bool propset_ok = true;
    uint32_t glass_tier = ARAHKAN_GLASS_TIER_SOLID;

    const char *profile = "balanced";
    for (uint32_t li = 0; li < 3; li++) {
        for (uint32_t st = 0; st < 2; st++) {
            ArahkanWinNotchFrameC f;
            memset(&f, 0, sizeof(f));
            f.pose_w = (st == ARAHKAN_STATE_EXPANDED) ? 444.0f : 236.0f;
            f.pose_h = (st == ARAHKAN_STATE_EXPANDED) ? 264.0f : 34.0f;
            f.pose_radius = (st == ARAHKAN_STATE_EXPANDED) ? 22.0f : 17.0f;
            f.pose_opacity = 1.0f;
            f.packed_meta = st | (layouts[li] << 4) | (ARAHKAN_MATERIAL_GLASS_LIVE << 8)
                | ARAHKAN_META_DARK | ARAHKAN_META_SCREEN_CAPTURE_EXCLUDED;
            f.bottleneck_pct = 74u;

            ArahkanWinPlacementC places[2];
            memset(places, 0, sizeof(places));
            places[0].x = 400;
            places[0].y = 12;
            places[0].width = (uint32_t)f.pose_w;
            places[0].height = (uint32_t)f.pose_h;
            places[1].x = 1920;
            places[1].y = 12;
            places[1].width = (uint32_t)f.pose_w;
            places[1].height = (uint32_t)f.pose_h;

            if (arahkan_win_shell_apply_frame(handle, &f, places, 2u, NULL, 0u, NULL, 0u,
                                              (const uint8_t *)profile, strlen(profile)) != 0
                || sh->slot_count < 2) {
                layout_ok = 0u;
                break;
            }
            ArahkanWinSlot *s0 = &sh->slots[0];
            glass_tier = s0->glass_tier;
            LONG_PTR show_ex = GetWindowLongPtrW(s0->show_hwnd, GWL_EXSTYLE);
            if ((show_ex & WS_EX_TRANSPARENT) == 0 || (show_ex & WS_EX_NOACTIVATE) == 0) {
                trans_ok = false;
            }
            LRESULT ma = SendMessageW(s0->input_hwnd, WM_MOUSEACTIVATE, 0, 0);
            LONG_PTR input_ex = GetWindowLongPtrW(s0->input_hwnd, GWL_EXSTYLE);
            if (ma != MA_NOACTIVATE || (input_ex & WS_EX_NOACTIVATE) == 0) {
                noact_ok = false;
            }
            RECT rbox;
            if (GetWindowRgnBox(s0->input_hwnd, &rbox) == ERROR || rbox.right <= rbox.left || rbox.bottom <= rbox.top) {
                rgn_ok = false;
            }
            if (s0->props.w <= 0.0f || s0->props.h <= 0.0f || s0->props.opacity <= 0.0f) {
                propset_ok = false;
            }
            DWORD affinity = 0;
            if (GetWindowDisplayAffinity(s0->show_hwnd, &affinity)) {
                if (affinity != WDA_EXCLUDEFROMCAPTURE) sharing_ok = false;
            }
        }
        layout_ok++;
    }

    if (sh->slot_count >= 1 && sh->slots[0].show_hwnd) flags |= ARAHKAN_WIN_SMOKE_SHOW_CREATED;
    if (sh->slot_count >= 1 && sh->slots[0].input_hwnd) flags |= ARAHKAN_WIN_SMOKE_INPUT_CREATED;
    if (trans_ok) flags |= ARAHKAN_WIN_SMOKE_TRANSPARENT_OK;
    if (noact_ok) flags |= ARAHKAN_WIN_SMOKE_NOACTIVATE_OK;
    if (rgn_ok) flags |= ARAHKAN_WIN_SMOKE_RGN_OK;
    if (propset_ok) flags |= ARAHKAN_WIN_SMOKE_PROPSET_OK;
    if (glass_tier <= ARAHKAN_GLASS_TIER_SOLID) flags |= ARAHKAN_WIN_SMOKE_BACKDROP_OK;
    if (probe_d3d12_warp()) flags |= ARAHKAN_WIN_SMOKE_D3D12_WARP_OK;
    if (sharing_ok) flags |= ARAHKAN_WIN_SMOKE_SHARING_NONE_OK;
    if (layout_ok == 3u) flags |= ARAHKAN_WIN_SMOKE_ALL_LAYOUTS_OK;

    uint32_t rss_kib = get_process_rss_kib();
    out_report->rss_kib = rss_kib;
    if (rss_kib > 0u && rss_kib < 262144u) {
        flags |= ARAHKAN_WIN_SMOKE_RSS_BOUNDED_OK;
    }

    const char *profs = "balanced\0free-first";
    sh->profile_count = parse_nul_profiles((const uint8_t *)profs, strlen("balanced") + 1 + strlen("free-first"), sh->profiles);
    strcpy_s(sh->active_profile, 64, "balanced");
    HMENU menu = build_win_menu(sh);
    out_report->menu_items_count = menu ? (uint32_t)GetMenuItemCount(menu) : 0u;
    if (menu) DestroyMenu(menu);

    out_report->layout_count = layout_ok;
    out_report->glass_tier = glass_tier;
    int32_t auto_st = arahkan_win_shell_get_autostart();
    out_report->autostart_enabled = auto_st > 0 ? 1u : 0u;
    flags |= ARAHKAN_WIN_SMOKE_AUTOSTART_QUERIED;
    out_report->flags = flags;

    arahkan_win_shell_destroy(handle);
    return 0;
}

#endif // defined(_WIN32)
