#if defined(__APPLE__)
#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#import <QuartzCore/QuartzCore.h>
#import <ServiceManagement/ServiceManagement.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

// Canonical C ABI structs (all 4-byte aligned, <= 64 bytes).
typedef struct {
    float pose_w;
    float pose_h;
    float pose_radius;
    float pose_opacity;
    uint32_t packed_meta;
    uint32_t bottleneck_pct;
    uint32_t reserved;
} ArahkanNotchFrameC;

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
} ArahkanPlacementC;

typedef struct {
    uint32_t remaining_pct;
    uint32_t health;
    uint32_t provider_off;
    uint32_t provider_len;
    uint32_t account_off;
    uint32_t account_len;
} ArahkanNotchAccountC;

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
} ArahkanMonitorC;

typedef struct {
    uint32_t dark_mode;
    uint32_t reduced_motion;
    uint32_t reduced_transparency;
    uint32_t fullscreen_active;
    int32_t pointer_x;
    int32_t pointer_y;
    uint32_t screen_gen;
} ArahkanOsStateC;

typedef struct {
    uint32_t flags;
    uint32_t active_profile_off;
    uint32_t active_profile_len;
    uint32_t profile_count;
} ArahkanTrayMenuC;

typedef struct {
    uint32_t kind;
    uint32_t value;
    uint32_t text_len;
} ArahkanEventC;

typedef struct {
    uint32_t flags;
    uint32_t menu_items_count;
    uint32_t layout_count;
    uint32_t autostart_enabled;
} ArahkanSmokeReportC;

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
    ARAHKAN_SMOKE_PANEL_CREATED = (1u << 0),
    ARAHKAN_SMOKE_NON_ACTIVATING_OK = (1u << 1),
    ARAHKAN_SMOKE_GLASS_VIEW_CREATED = (1u << 2),
    ARAHKAN_SMOKE_USED_GLASS_EFFECT_VIEW = (1u << 3),
    ARAHKAN_SMOKE_VISUAL_EFFECT_FALLBACK_OK = (1u << 4),
    ARAHKAN_SMOKE_TRACKING_AREA_ATTACHED = (1u << 5),
    ARAHKAN_SMOKE_CLICK_THROUGH_OK = (1u << 6),
    ARAHKAN_SMOKE_SHARING_NONE_OK = (1u << 7),
    ARAHKAN_SMOKE_ALL_LAYOUTS_OK = (1u << 8),
    ARAHKAN_SMOKE_CLEARANCE_38PX_OK = (1u << 9),
    ARAHKAN_SMOKE_AUTOSTART_QUERIED = (1u << 10),
};

#define ARAHKAN_EVENT_CAP 64
#define ARAHKAN_MAX_ACCOUNTS 4
#define ARAHKAN_ENVELOPE_W 640.0
#define ARAHKAN_ENVELOPE_H 340.0

static _Atomic uint32_t g_screen_gen = 0;

typedef struct {
    uint32_t kind;
    uint32_t value;
    char text[128];
} QueuedEvent;

static NSString *ns_from_bytes(const uint8_t *ptr, size_t len) {
    if (!ptr || len == 0) return @"";
    NSString *s = [[NSString alloc] initWithBytes:ptr length:len encoding:NSUTF8StringEncoding];
    return s ?: @"";
}

static NSColor *color_hex(uint32_t rgb, CGFloat alpha) {
    return [NSColor colorWithSRGBRed:(CGFloat)((rgb >> 16) & 0xFFu) / 255.0
                               green:(CGFloat)((rgb >> 8) & 0xFFu) / 255.0
                                blue:(CGFloat)(rgb & 0xFFu) / 255.0
                               alpha:alpha];
}

static NSColor *status_color(uint32_t health, bool dark) {
    switch (health) {
        case 0: return color_hex(dark ? 0x34D399u : 0x047857u, 1.0);
        case 1: return color_hex(dark ? 0xFBBF24u : 0xB45309u, 1.0);
        case 2: return color_hex(dark ? 0xFB7185u : 0xBE123Cu, 1.0);
        default: return color_hex(dark ? 0x94A3B8u : 0x475569u, 1.0);
    }
}

static void set_glass_kvc_safe(NSView *gv, id value, NSString *key, NSString *setter_name) {
    if (!gv || !key || !setter_name) return;
    SEL setter = NSSelectorFromString(setter_name);
    if (!setter || ![gv respondsToSelector:setter]) return;
    @try {
        [gv setValue:value forKey:key];
    } @catch (NSException *ex) {
        (void)ex;
    }
}

static NSView *make_glass_view(NSRect frame, bool *used_native) {
    if (@available(macOS 26.0, *)) {
        Class cls = NSClassFromString(@"NSGlassEffectView");
        if (cls && [cls isSubclassOfClass:[NSView class]]) {
            @try {
                NSView *gv = (NSView *)[[cls alloc] initWithFrame:frame];
                if (gv) {
                    if (used_native) *used_native = true;
                    return gv;
                }
            } @catch (NSException *ex) {
                (void)ex;
            }
        }
    }
    if (used_native) *used_native = false;
    NSVisualEffectView *v = [[NSVisualEffectView alloc] initWithFrame:frame];
    v.material = NSVisualEffectMaterialPopover;
    v.blendingMode = NSVisualEffectBlendingModeBehindWindow;
    v.state = NSVisualEffectStateActive;
    return v;
}

static NSVisualEffectView *make_visual_effect_fallback(NSRect frame) {
    NSVisualEffectView *v = [[NSVisualEffectView alloc] initWithFrame:frame];
    v.material = NSVisualEffectMaterialHUDWindow;
    v.blendingMode = NSVisualEffectBlendingModeBehindWindow;
    v.state = NSVisualEffectStateActive;
    return v;
}

@interface ArahkanNotchPanel : NSPanel
@end

@implementation ArahkanNotchPanel
- (BOOL)canBecomeKeyWindow { return NO; }
- (BOOL)canBecomeMainWindow { return NO; }
@end

@class ArahkanShellObj;

@interface ArahkanNotchContentView : NSView
@property (nonatomic, assign) uint32_t state;
@property (nonatomic, assign) uint32_t layout;
@property (nonatomic, assign) bool dark;
@property (nonatomic, assign) bool stale;
@property (nonatomic, assign) bool paused;
@property (nonatomic, assign) bool privacyRedacted;
@property (nonatomic, assign) uint32_t health;
@property (nonatomic, assign) uint32_t bottleneckPct;
@property (nonatomic, assign) uint32_t topClearancePx;
@property (nonatomic, copy) NSString *activeProfile;
@property (nonatomic, strong) NSArray<NSDictionary *> *accounts;
@end

@implementation ArahkanNotchContentView

- (BOOL)isFlipped { return YES; }

- (void)drawRect:(NSRect)dirtyRect {
    (void)dirtyRect;
    NSRect bounds = self.bounds;
    if (bounds.size.width < 8.0 || bounds.size.height < 8.0) return;

    NSColor *accent = color_hex(self.dark ? 0x38BDF8u : 0x0284C7u, 1.0);
    // Redact status color, percentages, and active profile names in Privacy Mode so
    // captures never leak quota telemetry even if OS capture exclusion is unavailable.
    NSColor *stColor = self.privacyRedacted
        ? color_hex(self.dark ? 0x94A3B8u : 0x475569u, 1.0)
        : status_color(self.health, self.dark);
    NSColor *fg = self.dark ? [NSColor colorWithWhite:0.96 alpha:0.95] : [NSColor colorWithWhite:0.08 alpha:0.95];
    NSColor *muted = self.dark ? [NSColor colorWithWhite:0.74 alpha:0.80] : [NSColor colorWithWhite:0.32 alpha:0.85];
    NSFont *numFont = [NSFont monospacedDigitSystemFontOfSize:12.0 weight:NSFontWeightSemibold];
    NSFont *labelFont = [NSFont systemFontOfSize:11.0 weight:NSFontWeightMedium];
    NSFont *smallFont = [NSFont systemFontOfSize:10.0 weight:NSFontWeightRegular];

    CGFloat topY = (self.state == ARAHKAN_STATE_EXPANDED) ? (CGFloat)self.topClearancePx : 0.0;
    NSString *pctText = (self.stale || self.privacyRedacted)
        ? @"--"
        : [NSString stringWithFormat:@"%u%%", self.bottleneckPct];
    NSString *rawProfile = self.activeProfile.length > 0 ? self.activeProfile : @"balanced";
    NSString *profile = self.privacyRedacted ? @"Private" : rawProfile;

    NSDictionary *numAttrs = @{ NSFontAttributeName: numFont, NSForegroundColorAttributeName: fg };
    NSDictionary *labelAttrs = @{ NSFontAttributeName: labelFont, NSForegroundColorAttributeName: fg };
    NSDictionary *mutedAttrs = @{ NSFontAttributeName: smallFont, NSForegroundColorAttributeName: muted };

    if (self.state != ARAHKAN_STATE_EXPANDED) {
        if (self.layout == ARAHKAN_LAYOUT_RADIAL_POD) {
            CGFloat ringSize = 16.0;
            NSRect ringRect = NSMakeRect(12.0, (bounds.size.height - ringSize) * 0.5, ringSize, ringSize);
            NSBezierPath *track = [NSBezierPath bezierPathWithOvalInRect:ringRect];
            track.lineWidth = 2.0;
            [[accent colorWithAlphaComponent:0.25] setStroke];
            [track stroke];
            NSBezierPath *arc = [NSBezierPath bezierPath];
            CGPoint center = CGPointMake(NSMidX(ringRect), NSMidY(ringRect));
            CGFloat frac = (self.stale || self.privacyRedacted)
                ? 0.0
                : fmin(1.0, fmax(0.0, (CGFloat)self.bottleneckPct / 100.0));
            [arc appendBezierPathWithArcWithCenter:center radius:ringSize * 0.5 startAngle:90.0 endAngle:(90.0 - 360.0 * frac) clockwise:YES];
            arc.lineWidth = 2.0;
            [stColor setStroke];
            [arc stroke];
            [pctText drawAtPoint:NSMakePoint(36.0, (bounds.size.height - 15.0) * 0.5) withAttributes:numAttrs];
            [profile drawAtPoint:NSMakePoint(bounds.size.width - 78.0, (bounds.size.height - 13.0) * 0.5) withAttributes:mutedAttrs];
        } else if (self.layout == ARAHKAN_LAYOUT_SPLIT_WING) {
            NSBezierPath *dot = [NSBezierPath bezierPathWithOvalInRect:NSMakeRect(12.0, (bounds.size.height - 8.0) * 0.5, 8.0, 8.0)];
            [stColor setFill];
            [dot fill];
            [profile drawAtPoint:NSMakePoint(26.0, (bounds.size.height - 13.0) * 0.5) withAttributes:mutedAttrs];
            [pctText drawAtPoint:NSMakePoint(bounds.size.width - 44.0, (bounds.size.height - 15.0) * 0.5) withAttributes:numAttrs];
        } else {
            NSBezierPath *dot = [NSBezierPath bezierPathWithOvalInRect:NSMakeRect(12.0, (bounds.size.height - 8.0) * 0.5, 8.0, 8.0)];
            [stColor setFill];
            [dot fill];
            NSString *summary = self.paused ? @"Paused" : profile;
            [summary drawAtPoint:NSMakePoint(26.0, (bounds.size.height - 14.0) * 0.5) withAttributes:labelAttrs];
            [pctText drawAtPoint:NSMakePoint(bounds.size.width - 44.0, (bounds.size.height - 15.0) * 0.5) withAttributes:numAttrs];
        }
        return;
    }

    // Expanded panel content below the top clearance reserved for MacBook camera notch (38 px).
    CGFloat padX = 16.0;
    CGFloat headerY = topY + 12.0;
    NSString *title = (self.layout == ARAHKAN_LAYOUT_SPLIT_WING)
        ? @"Telemetry Split Wing"
        : ((self.layout == ARAHKAN_LAYOUT_RADIAL_POD) ? @"Radial Ring Pod" : @"Arahkan Notch");
    [title drawAtPoint:NSMakePoint(padX, headerY) withAttributes:labelAttrs];
    NSString *badge = self.privacyRedacted
        ? @"PRIVATE"
        : (self.paused ? @"PAUSED" : (self.stale ? @"STALE" : pctText));
    [badge drawAtPoint:NSMakePoint(bounds.size.width - padX - 58.0, headerY) withAttributes:numAttrs];

    CGFloat barY = headerY + 24.0;
    NSRect barTrack = NSMakeRect(padX, barY, bounds.size.width - padX * 2.0, 5.0);
    [[accent colorWithAlphaComponent:0.20] setFill];
    [[NSBezierPath bezierPathWithRoundedRect:barTrack xRadius:2.5 yRadius:2.5] fill];
    CGFloat frac = (self.stale || self.privacyRedacted)
        ? 0.0
        : fmin(1.0, fmax(0.0, (CGFloat)self.bottleneckPct / 100.0));
    NSRect barFill = NSMakeRect(padX, barY, barTrack.size.width * frac, 5.0);
    [stColor setFill];
    [[NSBezierPath bezierPathWithRoundedRect:barFill xRadius:2.5 yRadius:2.5] fill];

    CGFloat rowY = barY + 16.0;
    NSArray<NSDictionary *> *items = self.accounts ?: @[];
    for (NSDictionary *item in items) {
        if (rowY + 24.0 > bounds.size.height - 14.0) break;
        NSString *prov = self.privacyRedacted ? @"Provider" : (item[@"provider"] ?: @"Provider");
        NSString *acct = self.privacyRedacted ? @"Upstream Account" : (item[@"account"] ?: @"Account");
        uint32_t pct = [item[@"pct"] unsignedIntValue];
        uint32_t h = [item[@"health"] unsignedIntValue];
        NSColor *itemColor = self.privacyRedacted
            ? color_hex(self.dark ? 0x94A3B8u : 0x475569u, 1.0)
            : status_color(h, self.dark);
        NSBezierPath *dot = [NSBezierPath bezierPathWithOvalInRect:NSMakeRect(padX, rowY + 4.0, 6.0, 6.0)];
        [itemColor setFill];
        [dot fill];
        NSString *line = [NSString stringWithFormat:@"%@ · %@", prov, acct];
        [line drawAtPoint:NSMakePoint(padX + 12.0, rowY) withAttributes:mutedAttrs];
        NSString *rp = self.privacyRedacted ? @"--" : [NSString stringWithFormat:@"%u%%", pct];
        [rp drawAtPoint:NSMakePoint(bounds.size.width - padX - 38.0, rowY) withAttributes:numAttrs];
        rowY += 22.0;
    }

    NSString *footer = self.privacyRedacted
        ? @"Profile: Redacted"
        : [NSString stringWithFormat:@"Profile: %@", profile];
    [footer drawAtPoint:NSMakePoint(padX, bounds.size.height - 22.0) withAttributes:mutedAttrs];
}

@end

@interface ArahkanNotchRootView : NSView
@property (nonatomic, assign) NSRect pillRect;
@property (nonatomic, strong) NSTrackingArea *trackingAreaRef;
@property (nonatomic, weak) ArahkanShellObj *shellOwner;
- (void)installPillTracking;
@end

@interface ArahkanEdgeSensorView : NSView
@property (nonatomic, strong) NSTrackingArea *trackingAreaRef;
@property (nonatomic, weak) ArahkanShellObj *shellOwner;
- (void)installEdgeTracking;
@end

@interface ArahkanPanelSlot : NSObject
@property (nonatomic, strong) ArahkanNotchPanel *panel;
@property (nonatomic, strong) ArahkanNotchRootView *rootView;
@property (nonatomic, strong) NSView *pillContainer;
@property (nonatomic, strong) NSView *glassView;
@property (nonatomic, assign) bool glassIsNative;
@property (nonatomic, strong) ArahkanNotchContentView *contentView;
@property (nonatomic, strong) ArahkanNotchPanel *edgePanel;
@property (nonatomic, strong) ArahkanEdgeSensorView *edgeRootView;
- (void)updateMousePassthroughForScreenPoint:(NSPoint)screenPt;
- (void)hideAll;
- (void)destroy;
@end

@interface ArahkanShellObj : NSObject
@property (nonatomic, strong) NSMutableArray<ArahkanPanelSlot *> *slots;
@property (nonatomic, strong) NSStatusItem *statusItem;
@property (nonatomic, strong) NSMenu *trayMenu;
@property (nonatomic, strong) id screenObserver;
@property (nonatomic, strong) id globalMoveMonitor;
@property (nonatomic, strong) id localMoveMonitor;
@property (nonatomic, assign) pthread_mutex_t queueLock;
@property (nonatomic, assign) BOOL queueLockInit;
@property (nonatomic, assign) uint32_t qHead;
@property (nonatomic, assign) uint32_t qCount;
- (void)pushEventKind:(uint32_t)kind value:(uint32_t)value text:(const char *)text;
- (uint32_t)popEvent:(ArahkanEventC *)outEvent textPtr:(uint8_t *)textPtr textCap:(size_t)textCap;
- (NSMenu *)buildMenuWithFlags:(uint32_t)flags activeProfile:(NSString *)activeProfile profiles:(NSArray<NSString *> *)profiles;
- (ArahkanPanelSlot *)ensureSlotAtIndex:(size_t)index;
- (void)installObservers;
- (void)ensureStatusItem;
- (void)popupContextMenuAtEvent:(NSEvent *)event forView:(NSView *)view;
- (void)destroyResources;
@end

@implementation ArahkanNotchRootView

- (BOOL)isFlipped { return YES; }

- (NSView *)hitTest:(NSPoint)point {
    NSPoint local = [self convertPoint:point fromView:self.superview];
    if (NSPointInRect(local, self.pillRect)) {
        return [super hitTest:point] ?: self;
    }
    return nil;
}

- (void)installPillTracking {
    if (self.trackingAreaRef) {
        [self removeTrackingArea:self.trackingAreaRef];
        self.trackingAreaRef = nil;
    }
    // Track strictly the visible pill bounds (no NSTrackingInVisibleRect) so hover
    // transitions fire at the pill boundary rather than the 640x340 envelope.
    NSTrackingAreaOptions opts = NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways;
    NSTrackingArea *area = [[NSTrackingArea alloc] initWithRect:self.pillRect
                                                        options:opts
                                                          owner:self
                                                       userInfo:@{ @"zone": @"pill" }];
    [self addTrackingArea:area];
    self.trackingAreaRef = area;
}

- (void)mouseEntered:(NSEvent *)event {
    (void)event;
    [self.shellOwner pushEventKind:ARAHKAN_EV_HOVER_ENTER value:0 text:NULL];
}

- (void)mouseExited:(NSEvent *)event {
    (void)event;
    [self.shellOwner pushEventKind:ARAHKAN_EV_HOVER_LEAVE value:0 text:NULL];
}

- (void)mouseDown:(NSEvent *)event {
    NSPoint local = [self convertPoint:event.locationInWindow fromView:nil];
    if (NSPointInRect(local, self.pillRect)) {
        [self.shellOwner pushEventKind:ARAHKAN_EV_CLICK_TOGGLE value:0 text:NULL];
    } else {
        [self.shellOwner pushEventKind:ARAHKAN_EV_OUTSIDE_CLICK value:0 text:NULL];
    }
}

- (void)rightMouseDown:(NSEvent *)event {
    NSPoint local = [self convertPoint:event.locationInWindow fromView:nil];
    if (NSPointInRect(local, self.pillRect)) {
        [self.shellOwner popupContextMenuAtEvent:event forView:self];
    }
}

@end

@implementation ArahkanEdgeSensorView

- (BOOL)isFlipped { return YES; }

- (void)installEdgeTracking {
    if (self.trackingAreaRef) {
        [self removeTrackingArea:self.trackingAreaRef];
        self.trackingAreaRef = nil;
    }
    NSTrackingAreaOptions opts = NSTrackingMouseEnteredAndExited | NSTrackingActiveAlways | NSTrackingInVisibleRect;
    NSTrackingArea *area = [[NSTrackingArea alloc] initWithRect:self.bounds
                                                        options:opts
                                                          owner:self
                                                       userInfo:@{ @"zone": @"edge" }];
    [self addTrackingArea:area];
    self.trackingAreaRef = area;
}

- (void)mouseEntered:(NSEvent *)event {
    (void)event;
    [self.shellOwner pushEventKind:ARAHKAN_EV_EDGE_REVEAL_ENTER value:0 text:NULL];
}

@end

@implementation ArahkanPanelSlot

- (void)updateMousePassthroughForScreenPoint:(NSPoint)screenPt {
    if (!self.panel || !self.rootView) return;
    NSPoint winPt = [self.panel convertPointFromScreen:screenPt];
    NSPoint local = [self.rootView convertPoint:winPt fromView:nil];
    BOOL inside = NSPointInRect(local, self.rootView.pillRect);
    self.panel.ignoresMouseEvents = !inside;
}

- (void)hideAll {
    if (self.panel) [self.panel orderOut:nil];
    if (self.edgePanel) [self.edgePanel orderOut:nil];
}

- (void)destroy {
    if (self.edgePanel) {
        @try {
            [self.edgePanel orderOut:nil];
            [self.edgePanel close];
        } @catch (NSException *ex) {
            (void)ex;
        }
        self.edgePanel = nil;
    }
    self.edgeRootView = nil;
    if (self.panel) {
        @try {
            [self.panel orderOut:nil];
            [self.panel close];
        } @catch (NSException *ex) {
            (void)ex;
        }
        self.panel = nil;
    }
    self.rootView = nil;
    self.pillContainer = nil;
    self.glassView = nil;
    self.contentView = nil;
}

@end

@implementation ArahkanShellObj {
    QueuedEvent _queueBuf[ARAHKAN_EVENT_CAP];
}

- (instancetype)init {
    self = [super init];
    if (self) {
        _slots = [NSMutableArray array];
        if (pthread_mutex_init(&_queueLock, NULL) == 0) {
            _queueLockInit = YES;
        }
    }
    return self;
}

- (void)dealloc {
    [self destroyResources];
    if (_queueLockInit) {
        pthread_mutex_destroy(&_queueLock);
        _queueLockInit = NO;
    }
}

- (void)pushEventKind:(uint32_t)kind value:(uint32_t)value text:(const char *)text {
    if (!_queueLockInit) return;
    pthread_mutex_lock(&_queueLock);
    uint32_t idx = (_qHead + _qCount) % ARAHKAN_EVENT_CAP;
    if (_qCount == ARAHKAN_EVENT_CAP) {
        _qHead = (_qHead + 1) % ARAHKAN_EVENT_CAP;
    } else {
        _qCount++;
    }
    _queueBuf[idx].kind = kind;
    _queueBuf[idx].value = value;
    _queueBuf[idx].text[0] = '\0';
    if (text && text[0] != '\0') {
        size_t n = strlen(text);
        if (n >= sizeof(_queueBuf[idx].text)) n = sizeof(_queueBuf[idx].text) - 1;
        memcpy(_queueBuf[idx].text, text, n);
        _queueBuf[idx].text[n] = '\0';
    }
    pthread_mutex_unlock(&_queueLock);
}

- (uint32_t)popEvent:(ArahkanEventC *)outEvent textPtr:(uint8_t *)textPtr textCap:(size_t)textCap {
    if (!_queueLockInit || !outEvent) return 0;
    uint32_t got = 0;
    pthread_mutex_lock(&_queueLock);
    if (_qCount > 0) {
        QueuedEvent ev = _queueBuf[_qHead];
        _qHead = (_qHead + 1) % ARAHKAN_EVENT_CAP;
        _qCount--;
        outEvent->kind = ev.kind;
        outEvent->value = ev.value;
        size_t len = strlen(ev.text);
        if (len > textCap) len = textCap;
        outEvent->text_len = (uint32_t)len;
        if (len > 0 && textPtr) memcpy(textPtr, ev.text, len);
        got = 1;
    }
    pthread_mutex_unlock(&_queueLock);
    return got;
}

- (void)onMenuOpenDashboard:(id)sender { (void)sender; [self pushEventKind:ARAHKAN_EV_TRAY_OPEN_DASHBOARD value:0 text:NULL]; }
- (void)onMenuToggleNotch:(id)sender { (void)sender; [self pushEventKind:ARAHKAN_EV_TRAY_TOGGLE_NOTCH value:0 text:NULL]; }
- (void)onMenuTogglePrivacy:(id)sender { (void)sender; [self pushEventKind:ARAHKAN_EV_TRAY_TOGGLE_PRIVACY value:0 text:NULL]; }
- (void)onMenuToggleAutoHide:(id)sender { (void)sender; [self pushEventKind:ARAHKAN_EV_TRAY_TOGGLE_AUTO_HIDE value:0 text:NULL]; }
- (void)onMenuSyncQuotas:(id)sender { (void)sender; [self pushEventKind:ARAHKAN_EV_TRAY_SYNC_QUOTAS value:0 text:NULL]; }
- (void)onMenuTogglePaused:(id)sender { (void)sender; [self pushEventKind:ARAHKAN_EV_TRAY_TOGGLE_PAUSED value:0 text:NULL]; }
- (void)onMenuQuit:(id)sender { (void)sender; [self pushEventKind:ARAHKAN_EV_TRAY_QUIT value:0 text:NULL]; }
- (void)onMenuSwitchProfile:(NSMenuItem *)sender {
    NSString *prof = sender.representedObject;
    if ([prof isKindOfClass:[NSString class]] && prof.length > 0) {
        [self pushEventKind:ARAHKAN_EV_TRAY_SWITCH_PROFILE value:0 text:prof.UTF8String];
    }
}

- (NSMenu *)buildMenuWithFlags:(uint32_t)flags activeProfile:(NSString *)activeProfile profiles:(NSArray<NSString *> *)profiles {
    NSMenu *menu = [[NSMenu alloc] initWithTitle:@"Arahkan"];
    menu.autoenablesItems = NO;

    NSMenuItem *openItem = [[NSMenuItem alloc] initWithTitle:@"Open Dashboard" action:@selector(onMenuOpenDashboard:) keyEquivalent:@""];
    openItem.target = self;
    [menu addItem:openItem];

    NSMenuItem *notchItem = [[NSMenuItem alloc] initWithTitle:@"Toggle Notch Bar" action:@selector(onMenuToggleNotch:) keyEquivalent:@""];
    notchItem.target = self;
    [menu addItem:notchItem];

    NSMenuItem *profileParent = [[NSMenuItem alloc] initWithTitle:@"Route Profile" action:nil keyEquivalent:@""];
    NSMenu *profileSub = [[NSMenu alloc] initWithTitle:@"Route Profile"];
    profileSub.autoenablesItems = NO;
    for (NSString *prof in profiles) {
        NSMenuItem *pi = [[NSMenuItem alloc] initWithTitle:prof action:@selector(onMenuSwitchProfile:) keyEquivalent:@""];
        pi.target = self;
        pi.representedObject = prof;
        pi.state = [prof isEqualToString:activeProfile] ? NSControlStateValueOn : NSControlStateValueOff;
        [profileSub addItem:pi];
    }
    profileParent.submenu = profileSub;
    [menu addItem:profileParent];

    [menu addItem:[NSMenuItem separatorItem]];

    NSMenuItem *privacyItem = [[NSMenuItem alloc] initWithTitle:@"Privacy Mode" action:@selector(onMenuTogglePrivacy:) keyEquivalent:@""];
    privacyItem.target = self;
    privacyItem.state = (flags & ARAHKAN_TRAY_PRIVACY_MODE) ? NSControlStateValueOn : NSControlStateValueOff;
    [menu addItem:privacyItem];

    NSMenuItem *autoHideItem = [[NSMenuItem alloc] initWithTitle:@"Auto-Hide Notch Bar" action:@selector(onMenuToggleAutoHide:) keyEquivalent:@""];
    autoHideItem.target = self;
    autoHideItem.state = (flags & ARAHKAN_TRAY_AUTO_HIDE) ? NSControlStateValueOn : NSControlStateValueOff;
    [menu addItem:autoHideItem];

    NSMenuItem *syncItem = [[NSMenuItem alloc] initWithTitle:@"Sync Quotas" action:@selector(onMenuSyncQuotas:) keyEquivalent:@""];
    syncItem.target = self;
    [menu addItem:syncItem];

    // Toggle pauses Desktop live UI updates without affecting Gateway request routing.
    NSString *pauseTitle = (flags & ARAHKAN_TRAY_PAUSED) ? @"Resume Live Updates" : @"Pause Live Updates";
    NSMenuItem *pauseItem = [[NSMenuItem alloc] initWithTitle:pauseTitle action:@selector(onMenuTogglePaused:) keyEquivalent:@""];
    pauseItem.target = self;
    [menu addItem:pauseItem];

    [menu addItem:[NSMenuItem separatorItem]];

    NSString *quitTitle = (flags & ARAHKAN_TRAY_MANAGES_DAEMON) ? @"Quit Arahkan & Stop Gateway" : @"Quit Arahkan";
    NSMenuItem *quitItem = [[NSMenuItem alloc] initWithTitle:quitTitle action:@selector(onMenuQuit:) keyEquivalent:@""];
    quitItem.target = self;
    [menu addItem:quitItem];

    return menu;
}

- (void)installObservers {
    if (!self.screenObserver) {
        self.screenObserver = [[NSNotificationCenter defaultCenter]
            addObserverForName:NSApplicationDidChangeScreenParametersNotification
                        object:nil
                         queue:nil
                    usingBlock:^(NSNotification *note) {
                        (void)note;
                        atomic_fetch_add(&g_screen_gen, 1u);
                    }];
    }
    __weak ArahkanShellObj *weakSelf = self;
    if (!self.globalMoveMonitor) {
        @try {
            self.globalMoveMonitor = [NSEvent addGlobalMonitorForEventsMatchingMask:NSEventMaskMouseMoved
                                                                            handler:^(NSEvent *ev) {
                                                                                (void)ev;
                                                                                ArahkanShellObj *strong = weakSelf;
                                                                                if (!strong) return;
                                                                                NSPoint pt = [NSEvent mouseLocation];
                                                                                for (ArahkanPanelSlot *s in strong.slots) {
                                                                                    [s updateMousePassthroughForScreenPoint:pt];
                                                                                }
                                                                            }];
        } @catch (NSException *ex) {
            (void)ex;
        }
    }
    if (!self.localMoveMonitor) {
        @try {
            self.localMoveMonitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskMouseMoved
                                                                          handler:^NSEvent *(NSEvent *ev) {
                                                                              ArahkanShellObj *strong = weakSelf;
                                                                              if (strong) {
                                                                                  NSPoint pt = [NSEvent mouseLocation];
                                                                                  for (ArahkanPanelSlot *s in strong.slots) {
                                                                                      [s updateMousePassthroughForScreenPoint:pt];
                                                                                  }
                                                                              }
                                                                              return ev;
                                                                          }];
        } @catch (NSException *ex) {
            (void)ex;
        }
    }
}

- (ArahkanPanelSlot *)ensureSlotAtIndex:(size_t)index {
    if (index < self.slots.count) {
        return self.slots[index];
    }
    @try {
        (void)[NSApplication sharedApplication];
        NSRect envRect = NSMakeRect(0.0, 0.0, ARAHKAN_ENVELOPE_W, ARAHKAN_ENVELOPE_H);
        NSWindowStyleMask style = NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel;
        ArahkanNotchPanel *panel = [[ArahkanNotchPanel alloc] initWithContentRect:envRect
                                                                       styleMask:style
                                                                         backing:NSBackingStoreBuffered
                                                                           defer:NO];
        if (!panel) return nil;
        panel.opaque = NO;
        panel.backgroundColor = [NSColor clearColor];
        panel.hasShadow = NO;
        panel.hidesOnDeactivate = NO;
        panel.floatingPanel = YES;
        panel.becomesKeyOnlyIfNeeded = YES;
        panel.level = NSStatusWindowLevel;
        panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces
            | NSWindowCollectionBehaviorStationary
            | NSWindowCollectionBehaviorIgnoresCycle;
        panel.ignoresMouseEvents = YES;
        panel.acceptsMouseMovedEvents = YES;

        ArahkanNotchRootView *root = [[ArahkanNotchRootView alloc] initWithFrame:envRect];
        root.wantsLayer = YES;
        root.layer.backgroundColor = [NSColor clearColor].CGColor;
        root.pillRect = NSMakeRect((ARAHKAN_ENVELOPE_W - 236.0) * 0.5, 0.0, 236.0, 34.0);
        root.shellOwner = self;

        NSView *pill = [[NSView alloc] initWithFrame:root.pillRect];
        pill.wantsLayer = YES;
        pill.layer.cornerCurve = kCACornerCurveContinuous;
        pill.layer.masksToBounds = YES;

        bool usedNative = false;
        NSView *glass = make_glass_view(pill.bounds, &usedNative);
        glass.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        [pill addSubview:glass];

        ArahkanNotchContentView *content = [[ArahkanNotchContentView alloc] initWithFrame:pill.bounds];
        content.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        [pill addSubview:content];

        [root addSubview:pill];
        [root installPillTracking];
        panel.contentView = root;

        // Separate transparent edge-sensor panel spanning the full display edge for AutoHide.
        ArahkanNotchPanel *edgePanel = [[ArahkanNotchPanel alloc] initWithContentRect:NSMakeRect(0.0, 0.0, 236.0, 2.0)
                                                                            styleMask:style
                                                                              backing:NSBackingStoreBuffered
                                                                                defer:NO];
        ArahkanEdgeSensorView *edgeRoot = nil;
        if (edgePanel) {
            edgePanel.opaque = NO;
            edgePanel.backgroundColor = [NSColor clearColor];
            edgePanel.hasShadow = NO;
            edgePanel.hidesOnDeactivate = NO;
            edgePanel.floatingPanel = YES;
            edgePanel.level = NSStatusWindowLevel + 1;
            edgePanel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces
                | NSWindowCollectionBehaviorStationary
                | NSWindowCollectionBehaviorIgnoresCycle;
            edgePanel.ignoresMouseEvents = YES;
            edgePanel.acceptsMouseMovedEvents = YES;
            edgeRoot = [[ArahkanEdgeSensorView alloc] initWithFrame:NSMakeRect(0.0, 0.0, 236.0, 2.0)];
            edgeRoot.shellOwner = self;
            [edgeRoot installEdgeTracking];
            edgePanel.contentView = edgeRoot;
        }

        ArahkanPanelSlot *slot = [[ArahkanPanelSlot alloc] init];
        slot.panel = panel;
        slot.rootView = root;
        slot.pillContainer = pill;
        slot.glassView = glass;
        slot.glassIsNative = usedNative;
        slot.contentView = content;
        slot.edgePanel = edgePanel;
        slot.edgeRootView = edgeRoot;
        [self.slots addObject:slot];
        return slot;
    } @catch (NSException *ex) {
        (void)ex;
        return nil;
    }
}

- (void)ensureStatusItem {
    if (self.statusItem) return;
    @try {
        (void)[NSApplication sharedApplication];
        NSStatusItem *item = [[NSStatusBar systemStatusBar] statusItemWithLength:NSVariableStatusItemLength];
        if (item && item.button) {
            item.button.title = @"A";
            item.button.toolTip = @"Arahkan";
        }
        self.statusItem = item;
    } @catch (NSException *ex) {
        (void)ex;
    }
}

- (void)popupContextMenuAtEvent:(NSEvent *)event forView:(NSView *)view {
    if (!self.trayMenu) {
        self.trayMenu = [self buildMenuWithFlags:0 activeProfile:@"balanced" profiles:@[@"balanced"]];
    }
    if (view && self.trayMenu) {
        [NSMenu popUpContextMenu:self.trayMenu withEvent:event forView:view];
    }
}

- (void)destroyResources {
    if (self.screenObserver) {
        [[NSNotificationCenter defaultCenter] removeObserver:self.screenObserver];
        self.screenObserver = nil;
    }
    if (self.globalMoveMonitor) {
        [NSEvent removeMonitor:self.globalMoveMonitor];
        self.globalMoveMonitor = nil;
    }
    if (self.localMoveMonitor) {
        [NSEvent removeMonitor:self.localMoveMonitor];
        self.localMoveMonitor = nil;
    }
    if (self.statusItem) {
        @try {
            [[NSStatusBar systemStatusBar] removeStatusItem:self.statusItem];
        } @catch (NSException *ex) {
            (void)ex;
        }
        self.statusItem = nil;
    }
    for (ArahkanPanelSlot *slot in self.slots) {
        [slot destroy];
    }
    [self.slots removeAllObjects];
    self.trayMenu = nil;
}

@end

static NSArray<NSString *> *split_nul_strings(const uint8_t *ptr, size_t len) {
    NSMutableArray<NSString *> *out = [NSMutableArray array];
    if (!ptr || len == 0) return out;
    size_t start = 0;
    for (size_t i = 0; i <= len; i++) {
        if (i == len || ptr[i] == 0) {
            if (i > start) {
                NSString *s = [[NSString alloc] initWithBytes:ptr + start length:(i - start) encoding:NSUTF8StringEncoding];
                if (s && s.length > 0) [out addObject:s];
            }
            start = i + 1;
        }
    }
    return out;
}

static CGFloat primary_screen_top_height(void) {
    NSArray<NSScreen *> *screens = [NSScreen screens];
    if (screens.count == 0) return 900.0;
    return screens[0].frame.size.height;
}

uint32_t arahkan_macos_shell_is_supported(void) {
    return 1u;
}

uint64_t arahkan_macos_shell_create(void) {
    @autoreleasepool {
        ArahkanShellObj *obj = [[ArahkanShellObj alloc] init];
        if (!obj) return 0;
        [obj installObservers];
        return (uint64_t)(uintptr_t)(__bridge_retained void *)obj;
    }
}

void arahkan_macos_shell_destroy(uint64_t handle) {
    if (handle == 0) return;
    @autoreleasepool {
        ArahkanShellObj *obj = (__bridge_transfer ArahkanShellObj *)(void *)(uintptr_t)handle;
        [obj destroyResources];
        obj = nil;
    }
}

int32_t arahkan_macos_shell_apply_frame(
    uint64_t handle,
    const ArahkanNotchFrameC *frame,
    const ArahkanPlacementC *placements,
    size_t placements_len,
    const ArahkanNotchAccountC *accounts,
    size_t accounts_len,
    const uint8_t *text_ptr,
    size_t text_len,
    const uint8_t *profile_ptr,
    size_t profile_len
) {
    if (handle == 0 || !frame) return -1;
    @autoreleasepool {
        ArahkanShellObj *obj = (__bridge ArahkanShellObj *)(void *)(uintptr_t)handle;
        [obj installObservers];

        uint32_t meta = frame->packed_meta;
        uint32_t state = meta & 0xFu;
        uint32_t layout = (meta >> 4) & 0xFu;
        uint32_t material = (meta >> 8) & 0xFu;
        uint32_t health = (meta >> 12) & 0xFu;
        bool dark = (meta & ARAHKAN_META_DARK) != 0;
        bool screenCaptureExcluded = (meta & ARAHKAN_META_SCREEN_CAPTURE_EXCLUDED) != 0;
        bool privacyRedacted = (meta & ARAHKAN_META_PRIVACY_REDACTED) != 0;
        bool stale = (meta & ARAHKAN_META_STALE) != 0;
        bool paused = (meta & ARAHKAN_META_PAUSED) != 0;

        NSString *activeProfile = ns_from_bytes(profile_ptr, profile_len);
        NSMutableArray<NSDictionary *> *acctItems = [NSMutableArray array];
        size_t acctCount = accounts_len > ARAHKAN_MAX_ACCOUNTS ? ARAHKAN_MAX_ACCOUNTS : accounts_len;
        for (size_t i = 0; i < acctCount; i++) {
            const ArahkanNotchAccountC *a = &accounts[i];
            NSString *prov = @"Provider";
            NSString *acct = @"Account";
            if (text_ptr && (size_t)a->provider_off + (size_t)a->provider_len <= text_len) {
                prov = ns_from_bytes(text_ptr + a->provider_off, a->provider_len);
            }
            if (text_ptr && (size_t)a->account_off + (size_t)a->account_len <= text_len) {
                acct = ns_from_bytes(text_ptr + a->account_off, a->account_len);
            }
            [acctItems addObject:@{
                @"provider": prov,
                @"account": acct,
                @"pct": @(a->remaining_pct),
                @"health": @(a->health),
            }];
        }

        CGFloat topH = primary_screen_top_height();
        NSPoint mouseScreen = [NSEvent mouseLocation];
        NSColor *rimColor = dark ? [NSColor colorWithWhite:1.0 alpha:0.20] : [NSColor colorWithWhite:0.0 alpha:0.14];
        CGFloat tintAlpha = (material == ARAHKAN_MATERIAL_GLASS_SUBTLE) ? 0.52 : (dark ? 0.74 : 0.78);
        NSColor *tint = color_hex(dark ? 0x0B1120u : 0xF8FAFCu, (material == ARAHKAN_MATERIAL_SOLID) ? 1.0 : tintAlpha);

        for (size_t i = 0; i < placements_len; i++) {
            const ArahkanPlacementC *p = &placements[i];
            ArahkanPanelSlot *slot = [obj ensureSlotAtIndex:i];
            if (!slot) return -1;

            bool seatedOverNotch = (p->flags & ARAHKAN_PLACE_SEATED_OVER_NOTCH) != 0;
            bool hasEdgeSensor = (p->flags & ARAHKAN_PLACE_HAS_EDGE_SENSOR) != 0;

            ArahkanNotchPanel *panel = slot.panel;
            panel.level = seatedOverNotch ? (NSStatusWindowLevel + 1) : NSStatusWindowLevel;
            // Sets legacy NSWindowSharingNone per Issue #34. Capture exclusion is not guaranteed
            // on macOS 15.4+ ScreenCaptureKit, so Privacy Mode also redacts rendered content.
            [panel setSharingType:screenCaptureExcluded ? NSWindowSharingNone : NSWindowSharingReadOnly];

            CGFloat envW = fmax((CGFloat)p->width, ARAHKAN_ENVELOPE_W);
            CGFloat envH = fmax((CGFloat)p->height, ARAHKAN_ENVELOPE_H);
            CGFloat pillW = fmax(2.0, (CGFloat)(frame->pose_w > 0.0f ? frame->pose_w : (float)p->width));
            CGFloat pillH = fmax(2.0, (CGFloat)(frame->pose_h > 0.0f ? frame->pose_h : (float)p->height));
            CGFloat radius = fmax(0.0, (CGFloat)frame->pose_radius);
            CGFloat opacity = fmin(1.0, fmax(0.0, (CGFloat)frame->pose_opacity));

            CGFloat centerX = (CGFloat)p->x + (CGFloat)p->width * 0.5;
            CGFloat envOriginX = centerX - envW * 0.5;
            CGFloat envTopY = (CGFloat)p->y;
            CGFloat appKitY = topH - (envTopY + envH);
            [panel setFrame:NSMakeRect(envOriginX, appKitY, envW, envH) display:NO];

            NSRect pillRect = NSMakeRect((envW - pillW) * 0.5, 0.0, pillW, pillH);
            slot.rootView.frame = NSMakeRect(0.0, 0.0, envW, envH);
            slot.rootView.pillRect = pillRect;
            [slot.rootView installPillTracking];

            slot.pillContainer.frame = pillRect;
            slot.pillContainer.alphaValue = opacity;
            slot.pillContainer.layer.cornerRadius = radius;
            slot.pillContainer.layer.cornerCurve = kCACornerCurveContinuous;
            slot.pillContainer.layer.borderWidth = 1.0;
            slot.pillContainer.layer.borderColor = rimColor.CGColor;

            if (material == ARAHKAN_MATERIAL_SOLID) {
                slot.glassView.hidden = YES;
                slot.pillContainer.layer.backgroundColor = tint.CGColor;
            } else {
                slot.glassView.hidden = NO;
                slot.pillContainer.layer.backgroundColor = [NSColor clearColor].CGColor;
                if (slot.glassIsNative) {
                    set_glass_kvc_safe(slot.glassView, @(radius), @"cornerRadius", @"setCornerRadius:");
                    set_glass_kvc_safe(slot.glassView, tint, @"tintColor", @"setTintColor:");
                } else {
                    slot.glassView.wantsLayer = YES;
                    slot.glassView.layer.backgroundColor = tint.CGColor;
                    NSAppearanceName apName = dark ? NSAppearanceNameVibrantDark : NSAppearanceNameVibrantLight;
                    slot.glassView.appearance = [NSAppearance appearanceNamed:apName];
                }
            }

            slot.contentView.state = state;
            slot.contentView.layout = layout;
            slot.contentView.dark = dark;
            slot.contentView.stale = stale;
            slot.contentView.paused = paused;
            slot.contentView.privacyRedacted = privacyRedacted;
            slot.contentView.health = health;
            slot.contentView.bottleneckPct = frame->bottleneck_pct;
            slot.contentView.topClearancePx = p->top_clearance_px;
            slot.contentView.activeProfile = activeProfile;
            slot.contentView.accounts = acctItems;
            [slot.contentView setNeedsDisplay:YES];

            [slot updateMousePassthroughForScreenPoint:mouseScreen];

            if (state == ARAHKAN_STATE_HIDDEN_FULLSCREEN || state == ARAHKAN_STATE_AUTO_HIDDEN) {
                [panel orderOut:nil];
            } else {
                [panel orderFrontRegardless];
            }

            // Dedicated full-display-edge sensor panel for AutoHide reveal.
            if (slot.edgePanel && slot.edgeRootView) {
                if (hasEdgeSensor && state == ARAHKAN_STATE_AUTO_HIDDEN && p->edge_w > 0 && p->edge_h > 0) {
                    CGFloat edgeAppKitY = topH - ((CGFloat)p->edge_y + (CGFloat)p->edge_h);
                    [slot.edgePanel setFrame:NSMakeRect((CGFloat)p->edge_x, edgeAppKitY, (CGFloat)p->edge_w, (CGFloat)p->edge_h) display:NO];
                    slot.edgeRootView.frame = NSMakeRect(0.0, 0.0, (CGFloat)p->edge_w, (CGFloat)p->edge_h);
                    [slot.edgeRootView installEdgeTracking];
                    [slot.edgePanel orderFrontRegardless];
                } else {
                    [slot.edgePanel orderOut:nil];
                }
            }
        }

        // Hide any extra panel slots beyond current placement count.
        for (size_t i = placements_len; i < obj.slots.count; i++) {
            [obj.slots[i] hideAll];
        }
        return 0;
    }
}

void arahkan_macos_shell_hide_all(uint64_t handle) {
    if (handle == 0) return;
    @autoreleasepool {
        ArahkanShellObj *obj = (__bridge ArahkanShellObj *)(void *)(uintptr_t)handle;
        for (ArahkanPanelSlot *slot in obj.slots) {
            [slot hideAll];
        }
    }
}

int32_t arahkan_macos_shell_sync_tray(
    uint64_t handle,
    const ArahkanTrayMenuC *menu,
    const uint8_t *profiles_ptr,
    size_t profiles_len
) {
    if (handle == 0 || !menu) return -1;
    @autoreleasepool {
        ArahkanShellObj *obj = (__bridge ArahkanShellObj *)(void *)(uintptr_t)handle;
        [obj ensureStatusItem];
        NSString *active = @"";
        if (profiles_ptr && (size_t)menu->active_profile_off + (size_t)menu->active_profile_len <= profiles_len) {
            active = ns_from_bytes(profiles_ptr + menu->active_profile_off, menu->active_profile_len);
        }
        NSArray<NSString *> *profiles = split_nul_strings(profiles_ptr, profiles_len);
        NSMenu *nsMenu = [obj buildMenuWithFlags:menu->flags activeProfile:active profiles:profiles];
        obj.trayMenu = nsMenu;
        if (obj.statusItem) {
            obj.statusItem.menu = nsMenu;
        }
        return 0;
    }
}

void arahkan_macos_shell_show_notification(
    uint64_t handle,
    const uint8_t *title_ptr,
    size_t title_len,
    const uint8_t *body_ptr,
    size_t body_len
) {
    (void)handle;
    @autoreleasepool {
        NSString *title = ns_from_bytes(title_ptr, title_len);
        NSString *body = ns_from_bytes(body_ptr, body_len);
        (void)title;
        (void)body;
    }
}

uint32_t arahkan_macos_shell_poll_event(
    uint64_t handle,
    ArahkanEventC *out_event,
    uint8_t *text_ptr,
    size_t text_cap
) {
    if (handle == 0 || !out_event) return 0;
    @autoreleasepool {
        ArahkanShellObj *obj = (__bridge ArahkanShellObj *)(void *)(uintptr_t)handle;
        return [obj popEvent:out_event textPtr:text_ptr textCap:text_cap];
    }
}

uint32_t arahkan_macos_shell_enumerate_monitors(
    ArahkanMonitorC *out_monitors,
    size_t monitors_cap,
    uint8_t *text_ptr,
    size_t text_cap
) {
    if (!out_monitors || monitors_cap == 0) return 0;
    @autoreleasepool {
        NSArray<NSScreen *> *screens = [NSScreen screens];
        if (screens.count == 0) return 0;
        CGFloat topH = screens[0].frame.size.height;
        size_t textOff = 0;
        uint32_t written = 0;
        for (NSUInteger i = 0; i < screens.count && written < monitors_cap; i++) {
            NSScreen *scr = screens[i];
            NSRect fr = scr.frame;
            NSRect vf = scr.visibleFrame;
            ArahkanMonitorC *m = &out_monitors[written];
            memset(m, 0, sizeof(*m));
            m->x = (int32_t)fr.origin.x;
            m->y = (int32_t)(topH - (fr.origin.y + fr.size.height));
            m->width = (uint32_t)fmax(1.0, fr.size.width);
            m->height = (uint32_t)fmax(1.0, fr.size.height);
            m->work_x = (int32_t)vf.origin.x;
            m->work_y = (int32_t)(topH - (vf.origin.y + vf.size.height));
            m->work_w = (uint32_t)fmax(1.0, vf.size.width);
            m->work_h = (uint32_t)fmax(1.0, vf.size.height);
            CGFloat scale = scr.backingScaleFactor > 0.0 ? scr.backingScaleFactor : 1.0;
            m->scale_pct = (uint32_t)(scale * 100.0 + 0.5);
            uint32_t flags = (i == 0) ? ARAHKAN_MON_PRIMARY : 0u;
            if (@available(macOS 12.0, *)) {
                NSEdgeInsets si = scr.safeAreaInsets;
                if (si.top > 0.0) {
                    flags |= ARAHKAN_MON_HAS_NOTCH;
                    CGFloat auxL = scr.auxiliaryTopLeftArea.size.width;
                    CGFloat auxR = scr.auxiliaryTopRightArea.size.width;
                    CGFloat notchW = fr.size.width - auxL - auxR;
                    m->notch_width = (uint32_t)fmax(0.0, notchW);
                    m->notch_height = (uint32_t)fmax(0.0, si.top);
                }
            }
            m->flags = flags;

            NSNumber *screenNum = scr.deviceDescription[@"NSScreenNumber"];
            NSString *monId = screenNum ? [NSString stringWithFormat:@"macos-%u", screenNum.unsignedIntValue] : [NSString stringWithFormat:@"macos-%lu", (unsigned long)i];
            NSString *monName = @"Display";
            if (@available(macOS 10.15, *)) {
                if (scr.localizedName.length > 0) monName = scr.localizedName;
            }
            const char *idUtf8 = monId.UTF8String;
            size_t idLen = idUtf8 ? strlen(idUtf8) : 0;
            if (text_ptr && textOff + idLen <= text_cap && idLen > 0) {
                memcpy(text_ptr + textOff, idUtf8, idLen);
                m->id_off = (uint32_t)textOff;
                m->id_len = (uint32_t)idLen;
                textOff += idLen;
            }
            const char *nameUtf8 = monName.UTF8String;
            size_t nameLen = nameUtf8 ? strlen(nameUtf8) : 0;
            if (text_ptr && textOff + nameLen <= text_cap && nameLen > 0) {
                memcpy(text_ptr + textOff, nameUtf8, nameLen);
                m->name_off = (uint32_t)textOff;
                m->name_len = (uint32_t)nameLen;
                textOff += nameLen;
            }
            written++;
        }
        return written;
    }
}

void arahkan_macos_shell_query_os_state(ArahkanOsStateC *out_state) {
    if (!out_state) return;
    memset(out_state, 0, sizeof(*out_state));
    out_state->dark_mode = 1u;
    out_state->screen_gen = atomic_load(&g_screen_gen);
    @autoreleasepool {
        @try {
            NSAppearance *ap = [NSApp effectiveAppearance] ?: [NSAppearance currentDrawingAppearance];
            if (ap) {
                NSAppearanceName best = [ap bestMatchFromAppearancesWithNames:@[NSAppearanceNameAqua, NSAppearanceNameDarkAqua]];
                out_state->dark_mode = [best isEqualToString:NSAppearanceNameAqua] ? 0u : 1u;
            }
            NSWorkspace *ws = [NSWorkspace sharedWorkspace];
            if (ws) {
                out_state->reduced_motion = ws.accessibilityDisplayShouldReduceMotion ? 1u : 0u;
                out_state->reduced_transparency = ws.accessibilityDisplayShouldReduceTransparency ? 1u : 0u;
            }
            NSPoint mouse = [NSEvent mouseLocation];
            CGFloat topH = primary_screen_top_height();
            out_state->pointer_x = (int32_t)mouse.x;
            out_state->pointer_y = (int32_t)(topH - mouse.y);

            // Match each frontmost layer-0 window to its containing display in top-left global coords,
            // accounting for macOS notched safeAreaInsets.top without treating maximized windows as fullscreen.
            NSArray<NSScreen *> *screens = [NSScreen screens];
            if (screens.count > 0) {
                NSRunningApplication *front = ws.frontmostApplication;
                pid_t frontPid = front ? front.processIdentifier : 0;
                if (frontPid > 0) {
                    CFArrayRef winList = CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID);
                    if (winList) {
                        CFIndex n = CFArrayGetCount(winList);
                        for (CFIndex i = 0; i < n; i++) {
                            CFDictionaryRef dict = (CFDictionaryRef)CFArrayGetValueAtIndex(winList, i);
                            if (!dict) continue;
                            int32_t layer = 0;
                            int32_t ownerPid = 0;
                            CFNumberRef layerRef = (CFNumberRef)CFDictionaryGetValue(dict, kCGWindowLayer);
                            CFNumberRef pidRef = (CFNumberRef)CFDictionaryGetValue(dict, kCGWindowOwnerPID);
                            if (layerRef) CFNumberGetValue(layerRef, kCFNumberSInt32Type, &layer);
                            if (pidRef) CFNumberGetValue(pidRef, kCFNumberSInt32Type, &ownerPid);
                            if (layer != 0 || ownerPid != frontPid) continue;
                            CFDictionaryRef boundsRef = (CFDictionaryRef)CFDictionaryGetValue(dict, kCGWindowBounds);
                            if (!boundsRef) continue;
                            CGRect b = CGRectZero;
                            if (!CGRectMakeWithDictionaryRepresentation(boundsRef, &b)) continue;
                            CGFloat cx = b.origin.x + b.size.width * 0.5;
                            CGFloat cy = b.origin.y + b.size.height * 0.5;
                            for (NSScreen *scr in screens) {
                                NSRect fr = scr.frame;
                                NSRect vf = scr.visibleFrame;
                                CGFloat sx = fr.origin.x;
                                CGFloat sy = topH - (fr.origin.y + fr.size.height);
                                CGFloat sw = fr.size.width;
                                CGFloat sh = fr.size.height;
                                if (cx < sx || cx >= sx + sw || cy < sy || cy >= sy + sh) continue;
                                CGFloat safeTop = 0.0;
                                if (@available(macOS 12.0, *)) {
                                    safeTop = scr.safeAreaInsets.top;
                                }
                                CGFloat visTop = topH - (vf.origin.y + vf.size.height);
                                CGFloat visH = vf.size.height;
                                CGFloat expectedH = (safeTop > 0.0) ? (sh - safeTop) : sh;
                                BOOL alignedX = fabs(b.origin.x - sx) <= 2.0;
                                BOOL alignedY = (fabs(b.origin.y - sy) <= 2.0)
                                    || (safeTop > 0.0 && fabs(b.origin.y - (sy + safeTop)) <= 2.0);
                                BOOL fullW = b.size.width >= sw - 2.0;
                                BOOL fullH = b.size.height >= expectedH - 2.0;
                                BOOL beyondWorkArea = (b.size.height > visH + 1.0) || (b.origin.y < visTop - 1.0);
                                if (alignedX && alignedY && fullW && fullH && beyondWorkArea) {
                                    out_state->fullscreen_active = 1u;
                                }
                                break;
                            }
                            if (out_state->fullscreen_active) break;
                        }
                        CFRelease(winList);
                    }
                }
            }
        } @catch (NSException *ex) {
            (void)ex;
        }
    }
}

int32_t arahkan_macos_shell_get_autostart(void) {
    @autoreleasepool {
        if (@available(macOS 13.0, *)) {
            @try {
                SMAppServiceStatus st = [SMAppService mainAppService].status;
                return (st == SMAppServiceStatusEnabled) ? 1 : 0;
            } @catch (NSException *ex) {
                (void)ex;
                return 0;
            }
        }
        return 0;
    }
}

int32_t arahkan_macos_shell_set_autostart(uint32_t enabled) {
    @autoreleasepool {
        if (@available(macOS 13.0, *)) {
            @try {
                NSError *err = nil;
                BOOL ok = enabled ? [[SMAppService mainAppService] registerAndReturnError:&err]
                                  : [[SMAppService mainAppService] unregisterAndReturnError:&err];
                (void)err;
                return ok ? 0 : -1;
            } @catch (NSException *ex) {
                (void)ex;
                return -1;
            }
        }
        return -1;
    }
}

int32_t arahkan_macos_shell_smoke_test(ArahkanSmokeReportC *out_report) {
    if (!out_report) return -1;
    memset(out_report, 0, sizeof(*out_report));
    @autoreleasepool {
        uint32_t flags = 0u;
        ArahkanShellObj *obj = [[ArahkanShellObj alloc] init];
        if (!obj) return -1;
        ArahkanPanelSlot *slot = [obj ensureSlotAtIndex:0];
        if (!slot || !slot.panel) return -1;

        flags |= ARAHKAN_SMOKE_PANEL_CREATED;
        ArahkanNotchPanel *panel = slot.panel;
        if ((panel.styleMask & NSWindowStyleMaskNonactivatingPanel) != 0
            && ![panel canBecomeKeyWindow]
            && ![panel canBecomeMainWindow]) {
            flags |= ARAHKAN_SMOKE_NON_ACTIVATING_OK;
        }
        if (slot.glassView) {
            flags |= ARAHKAN_SMOKE_GLASS_VIEW_CREATED;
        }
        if (slot.glassIsNative) {
            flags |= ARAHKAN_SMOKE_USED_GLASS_EFFECT_VIEW;
        }
        NSVisualEffectView *fallback = make_visual_effect_fallback(NSMakeRect(0.0, 0.0, 236.0, 34.0));
        if (fallback && fallback.blendingMode == NSVisualEffectBlendingModeBehindWindow) {
            flags |= ARAHKAN_SMOKE_VISUAL_EFFECT_FALLBACK_OK;
        }

        uint32_t layouts[3] = { ARAHKAN_LAYOUT_DYNAMIC_ISLAND, ARAHKAN_LAYOUT_SPLIT_WING, ARAHKAN_LAYOUT_RADIAL_POD };
        uint32_t layoutOkCount = 0u;
        bool clearanceOk = true;
        bool clickThroughOk = true;
        bool sharingNoneOk = true;
        bool trackingOk = true;
        uint64_t handle = (uint64_t)(uintptr_t)(__bridge void *)obj;
        const char *profile = "balanced";
        const char *text = "openaiPrimary";
        ArahkanNotchAccountC acct = { 74u, 0u, 0u, 6u, 6u, 7u };

        for (uint32_t li = 0; li < 3; li++) {
            for (uint32_t st = 0; st < 2; st++) {
                ArahkanNotchFrameC f;
                memset(&f, 0, sizeof(f));
                f.pose_w = (st == ARAHKAN_STATE_EXPANDED) ? 444.0f : 332.0f;
                f.pose_h = (st == ARAHKAN_STATE_EXPANDED) ? 302.0f : 34.0f;
                f.pose_radius = (st == ARAHKAN_STATE_EXPANDED) ? 22.0f : 15.0f;
                f.pose_opacity = 1.0f;
                f.packed_meta = st | (layouts[li] << 4) | (ARAHKAN_MATERIAL_GLASS_LIVE << 8)
                    | ARAHKAN_META_DARK | ARAHKAN_META_SCREEN_CAPTURE_EXCLUDED;
                f.bottleneck_pct = 74u;

                ArahkanPlacementC places[2];
                memset(places, 0, sizeof(places));
                places[0].x = 400;
                places[0].y = 0;
                places[0].width = (uint32_t)f.pose_w;
                places[0].height = (uint32_t)f.pose_h;
                places[0].top_clearance_px = (st == ARAHKAN_STATE_EXPANDED) ? 38u : 0u;
                places[0].flags = ARAHKAN_PLACE_SEATED_OVER_NOTCH;

                places[1].x = 1920;
                places[1].y = 25;
                places[1].width = (uint32_t)f.pose_w;
                places[1].height = (uint32_t)f.pose_h;
                places[1].top_clearance_px = 0u;
                places[1].flags = 0u;

                int32_t rc = arahkan_macos_shell_apply_frame(
                    handle, &f, places, 2u, &acct, 1u, (const uint8_t *)text, strlen(text),
                    (const uint8_t *)profile, strlen(profile)
                );
                if (rc != 0 || obj.slots.count < 2) {
                    layoutOkCount = 0u;
                    break;
                }
                if (st == ARAHKAN_STATE_EXPANDED && slot.contentView.topClearancePx != 38u) {
                    clearanceOk = false;
                }
                if (panel.sharingType != NSWindowSharingNone) {
                    sharingNoneOk = false;
                }
                // Tracking area must match the visible pill bounds, not the full envelope.
                if (!slot.rootView.trackingAreaRef
                    || (slot.rootView.trackingAreaRef.options & NSTrackingActiveAlways) == 0
                    || !NSEqualRects(slot.rootView.trackingAreaRef.rect, slot.rootView.pillRect)) {
                    trackingOk = false;
                }
                // Verify both view-level hitTest: (in superview coordinates) and window-level
                // ignoresMouseEvents passthrough outside vs inside the pill.
                NSPoint outsideLocal = NSMakePoint(4.0, ARAHKAN_ENVELOPE_H - 4.0);
                NSPoint insideLocal = NSMakePoint(NSMidX(slot.rootView.pillRect), NSMidY(slot.rootView.pillRect));
                NSPoint outsideSuper = [slot.rootView convertPoint:outsideLocal toView:slot.rootView.superview];
                NSPoint insideSuper = [slot.rootView convertPoint:insideLocal toView:slot.rootView.superview];
                if ([slot.rootView hitTest:outsideSuper] != nil || [slot.rootView hitTest:insideSuper] == nil) {
                    clickThroughOk = false;
                }
                NSPoint outsideWin = [slot.rootView convertPoint:outsideLocal toView:nil];
                NSPoint insideWin = [slot.rootView convertPoint:insideLocal toView:nil];
                NSPoint outsideScreen = [panel convertRectToScreen:NSMakeRect(outsideWin.x, outsideWin.y, 1.0, 1.0)].origin;
                NSPoint insideScreen = [panel convertRectToScreen:NSMakeRect(insideWin.x, insideWin.y, 1.0, 1.0)].origin;
                [slot updateMousePassthroughForScreenPoint:outsideScreen];
                if (!panel.ignoresMouseEvents) clickThroughOk = false;
                [slot updateMousePassthroughForScreenPoint:insideScreen];
                if (panel.ignoresMouseEvents) clickThroughOk = false;
            }
            layoutOkCount++;
        }
        if (trackingOk) flags |= ARAHKAN_SMOKE_TRACKING_AREA_ATTACHED;
        if (layoutOkCount == 3u) flags |= ARAHKAN_SMOKE_ALL_LAYOUTS_OK;
        if (clearanceOk) flags |= ARAHKAN_SMOKE_CLEARANCE_38PX_OK;
        if (clickThroughOk) flags |= ARAHKAN_SMOKE_CLICK_THROUGH_OK;
        if (sharingNoneOk) flags |= ARAHKAN_SMOKE_SHARING_NONE_OK;

        NSMenu *menu = [obj buildMenuWithFlags:ARAHKAN_TRAY_DASHBOARD_OPEN activeProfile:@"balanced" profiles:@[@"balanced", @"free-first"]];
        out_report->menu_items_count = menu ? (uint32_t)menu.numberOfItems : 0u;
        out_report->layout_count = layoutOkCount;

        int32_t autoStart = arahkan_macos_shell_get_autostart();
        out_report->autostart_enabled = autoStart > 0 ? 1u : 0u;
        flags |= ARAHKAN_SMOKE_AUTOSTART_QUERIED;
        out_report->flags = flags;

        [obj destroyResources];
        return 0;
    }
}

#endif // defined(__APPLE__)
