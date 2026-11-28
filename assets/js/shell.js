// ============================================
// assets/js/shell.js
// App Shell مشترك لكل صفحات SwiPex Pro
// - SwipexHeader : هيدر موحّد (رجوع + عنوان + slot + لوغو + حالة المزامنة)
// - SwipexShell  : Bottom Nav (5 عناصر) + زر + العائم + قائمة الإجراءات
//                 + قائمة ياليدين + لوحة الإشعارات + مودالات مشتركة + Toasts
// كل تعديل على اسم/أيقونة/ترتيب عنصر في التنقّل يتم من هذا الملف فقط.
// ============================================

(function (global) {
    "use strict";

    // ---------- جسر ثنائي الاتجاه إلى حالة التطبيق ($root) ----------
    // قوالب المكوّنات لا تصل إلى $root مباشرة، وكل خاصية غير معرّفة على المكوّن
    // تُقرأ undefined (فتفشل v-if) أو تُكتب بصمت (فتفشل v-model / @click).
    // هذه الخصائص المحسوبة القابلة للكتابة تصل بين القالب و appState.
    // ---------- جسر i18n: قوالب المكوّنات ← دالة t على جذر التطبيق ----------
    // قوالب المكوّنات لا تملك t مباشرة، لذا نمرّرها إلى $root الذي يملك methods.js
    const I18N_METHODS = {
        t(key, params) {
            const root = this.$root;
            return root && typeof root.t === "function" ? root.t(key, params) : key;
        },
        isRtl() {
            const root = this.$root;
            if (root && typeof root.isRtl === "boolean") return root.isRtl;
            const html = typeof document !== "undefined" && document.documentElement;
            const dir = html ? html.getAttribute("dir") : "rtl";
            return (dir || "rtl") === "rtl";
        },
        // i18n: تعكس الأيقونات الأفقية حسب اتجاه اللغة
        rtlIcon(rtlClass, ltrClass) {
            return this.isRtl() ? rtlClass : ltrClass;
        },
        statusLabel(statusName) {
            const root = this.$root;
            return root && typeof root.statusLabel === "function"
                ? root.statusLabel(statusName)
                : statusName;
        },
    };

    function rootState(key) {
        return {
            get() {
                return this.$root[key];
            },
            set(v) {
                this.$root[key] = v;
            },
        };
    }

    // ---------- قراءة الصفحة الحالية ----------
    function currentPage() {
        if (typeof document === "undefined") return "home";
        const b = document.body;
        const p = b && b.dataset ? b.dataset.page : "";
        return p || "home";
    }

    // ---------- عناصر الشريط السفلي (الترتيب المطلوب: من اليسار إلى اليمين) ----------
    const NAV_ITEMS = [
        { key: "settings", icon: "fa-user-cog", labelKey: "nav.settings", href: "settings.html" },
        { key: "tasks", icon: "fa-list-check", labelKey: "nav.tasks", href: "tasks.html", badge: "tasks" },
        { key: "home", icon: "fa-home", labelKey: "nav.home", href: "index.html" },
        { key: "yalidine", icon: "fa-shipping-fast", labelKey: "nav.yalidine", action: "yalidine" },
        { key: "archive", icon: "fa-archive", labelKey: "nav.archive", href: "archive.html" },
    ];

    // ---------- روابط ياليدين (نفسها الحالية، بلا تغيير) ----------
    const YALIDINE_LINKS = [
        {
            href: "https://yalidine.app/app/livraison/livrer_un_colis.php",
            icon: "fa-truck-fast",
            labelKey: "yalidine.distribution",
            color: "text-orange-600 dark:text-orange-400",
            hover: "hover:bg-orange-50 dark:hover:bg-orange-900/20",
        },
        {
            href: "https://yalidine.app/app/demande/ouverture/demande.php",
            icon: "fa-box-open",
            labelKey: "yalidine.open_request",
            color: "text-blue-600 dark:text-blue-400",
            hover: "hover:bg-blue-50 dark:hover:bg-blue-900/20",
        },
        {
            href: "https://yalidine.app/app/demande/prix/demande.php",
            icon: "fa-tags",
            labelKey: "yalidine.price_change",
            color: "text-green-600 dark:text-green-400",
            hover: "hover:bg-green-50 dark:hover:bg-green-900/20",
        },
    ];

    // ---------- إجراءات زر + (الرئيسية) ----------
    const FAB_ACTIONS_HOME = [
        {
            id: "bulk-sms",
            labelKey: "fab.bulk_sms",
            icon: "fa-paper-plane",
            gradient: "from-purple-500 to-violet-600",
            run: "openBulkSmsModal",
            requiresFlag: "bulkSmsEnabled",
        },
        {
            id: "focus",
            labelKey: "fab.focus_mode",
            icon: "fa-crosshairs",
            gradient: "from-amber-500 to-orange-600",
            run: "enterFocusMode",
        },
        {
            id: "add-parcel",
            labelKey: "fab.add_parcel",
            icon: "fa-box",
            gradient: "from-red-500 to-rose-600",
            run: null,
            click: "add-parcel",
        },
    ];

    // ---------- إجراءات زر + (الأرشيف) ----------
    const FAB_ACTIONS_ARCHIVE = [
        {
            id: "archive-export",
            labelKey: "archive.action_export",
            icon: "fa-file-export",
            gradient: "from-emerald-500 to-green-600",
            run: "openArchiveExportDialog",
        },
        {
            id: "archive-import",
            labelKey: "archive.action_import",
            icon: "fa-file-import",
            gradient: "from-blue-500 to-indigo-600",
            run: "openArchiveImport",
        },
    ];

    // ---------- قائمة النقاط الثلاث (موحّدة في كل الصفحات) ----------
    const TOP_MENU = [
        { id: "pdf", labelKey: "topmenu.import_pdf", icon: "fa-file-pdf", color: "text-red-500", run: "triggerPdfInput", homeOnly: true },
        { id: "excel", labelKey: "topmenu.import_excel", icon: "fa-file-excel", color: "text-blue-500", run: "triggerFileInput", homeOnly: true },
        { divider: true },
        { id: "dashboard", labelKey: "topmenu.dashboard", icon: "fa-chart-pie", color: "text-indigo-500", run: "openDashboard", homeOnly: true },
        { id: "archive", labelKey: "nav.archive", icon: "fa-archive", color: "text-purple-500", href: "archive.html" },
        { id: "export", labelKey: "topmenu.export", icon: "fa-file-export", color: "text-green-500", run: "exportExcel", homeOnly: true },
        { divider: true },
        { id: "guide", labelKey: "topmenu.guide", icon: "fa-book-open", color: "text-teal-500", run: "openGuide", homeOnly: true },
    ];

    // ============ الهيدر الموحّد ============
    const HeaderTemplate = `
<div class="app-header-bar sticky flex items-center justify-between shadow-lg" style="padding-top: max(6px, env(safe-area-inset-top)); padding-bottom: 6px;">
    <!-- يمين: زر الرجوع + أزرار الصفحة -->
    <div class="flex items-center gap-2 min-w-0">
        <button v-if="showBack" type="button" class="header-action flex-shrink-0" @click="goBack" :title="t('nav.back')">
            <i class="fas text-sm" :class="rtlIcon('fa-arrow-right', 'fa-arrow-left')"></i>
        </button>
        <slot name="actions"></slot>
    </div>

    <!-- الوسط: العنوان (أو لوقو SwiPex في الرئيسية) -->
    <div v-if="showLogo" class="flex items-center justify-center flex-shrink-0">
        <img src="assets/icons/logo.png" alt="SwiPex" class="h-8 rounded-lg" />
    </div>
    <h1 v-else class="text-sm sm:text-base font-bold flex items-center gap-2 min-w-0">
        <i class="fas" :class="[icon, 'text-white/90']"></i>
        <span class="truncate">{{ title }}</span>
    </h1>

    <!-- يسار: اللوغو + حالة المزامنة/الاتصال -->
    <div class="flex items-center gap-2 sm:gap-3 flex-shrink-0">
        <img v-if="!showLogo" src="assets/icons/logo.png" alt="SwiPex" class="h-7 rounded-lg hidden sm:block" />
        <!-- حالة المزامنة/الاتصال: زر واحد ثابت (غير قابل للضغط) بالأيقونة + شارة الاتصال الصغيرة فوقها -->
        <div class="header-status" role="status" :aria-label="statusTooltip" :title="statusTooltip">
            <i class="fas" :class="[syncInfo.icon, { 'animate-spin': syncInfo.spin }]" :style="{ color: syncInfo.color }"></i>
            <span class="nav-badge" :style="{ background: isOnline ? '#22c55e' : '#9ca3af' }">
                <i class="fas fa-wifi"></i>
            </span>
        </div>

        <!-- زر الإشعارات (أقصى يسار الهيدر) -->
        <button type="button" class="header-action" style="position: relative"
            :title="t('nav.notifications')" @click="toggleNotifications()">
            <i class="fas fa-bell"></i>
            <span v-if="unreadNotifications > 0" class="nav-badge"
                style="background:#ef4444">{{ unreadNotifications > 99 ? '99+' : unreadNotifications }}</span>
        </button>
    </div>
</div>
`;

    const SwipexHeader = {
        name: "SwipexHeader",
        template: HeaderTemplate,
        props: {
            title: { type: String, default: "" },
            icon: { type: String, default: "fa-box" },
            backHref: { type: String, default: "" },
            hideBack: { type: Boolean, default: false },
            showLogo: { type: Boolean, default: false },
        },
        computed: {
            page() {
                return this.$root.appPage;
            },
            showBack() {
                return !this.hideBack && this.page !== "home";
            },
            syncStatus() {
                return this.$root.syncStatus;
            },
            isOnline() {
                return this.$root.isOnline;
            },
            // أيقونة حالة المزامنة: الأيقونة + لونها + نص التلميح
            syncInfo() {
                const s = this.syncStatus;
                if (s === "syncing") return { icon: "fa-circle-notch", spin: true, key: "sync.syncing", color: "#93c5fd" };
                if (s === "synced") return { icon: "fa-check-circle", spin: false, key: "sync.saved", color: "#86efac" };
                if (s === "error") return { icon: "fa-exclamation-circle", spin: false, key: "sync.error", color: "#fca5a5" };
                if (s === "offline") return { icon: "fa-pause-circle", spin: false, key: "sync.stopped", color: "#d1d5db" };
                return { icon: "fa-pause-circle", spin: false, key: "sync.idle", color: "#d1d5db" };
            },
            statusTooltip() {
                return this.t(this.syncInfo.key) + " • " + this.t(this.isOnline ? "sync.online" : "sync.offline");
            },
            unreadNotifications() {
                const list = this.$root.notifications || [];
                return list.filter((n) => !n.read).length;
            },
        },
        methods: {
            ...I18N_METHODS,
            toggleNotifications() {
                const r = this.$root;
                r.showNotificationsPanel = !r.showNotificationsPanel;
                r.showFabMenu = false;
                r.showYalidineMenu = false;
                r.showTopMenu = false;
            },
            goBack() {
                const target = this.backHref || "index.html";
                if (this.page === target.replace(/\.html$/, "")) return;
                const root = this.$root;
                if (root && typeof root.navigate === "function") root.navigate(target);
                else window.location.href = target;
            },
        },
    };

    // ============ الشريط السفلي +FAB + المودالات المشتركة ============
    const ShellTemplate = `
<div v-if="$root.appUpdateAvailable" class="fixed inset-x-0 top-0 z-[250] p-2 sm:p-3 pointer-events-none"
    role="status" aria-live="polite">
    <section class="pointer-events-auto mx-auto max-w-3xl rounded-2xl border border-emerald-200 dark:border-emerald-800/60 bg-white/95 dark:bg-gray-900/95 shadow-xl backdrop-blur-md">
        <div class="flex items-start gap-3 p-3 sm:p-4">
            <div class="w-10 h-10 rounded-xl bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 flex items-center justify-center flex-shrink-0">
                <i class="fas fa-arrow-up"></i>
            </div>
            <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <h2 class="font-bold text-gray-900 dark:text-white">{{ t('update.available') }}</h2>
                    <span v-if="appUpdateVersion" class="text-xs font-bold text-emerald-700 dark:text-emerald-300">v{{ appUpdateVersion }}</span>
                </div>
                <ul v-if="appUpdateNotes.length" class="mt-1.5 space-y-1 text-xs text-gray-600 dark:text-gray-300">
                    <li v-for="(note, index) in appUpdateNotes" :key="index" class="flex gap-2">
                        <span class="text-emerald-500">•</span><span>{{ note }}</span>
                    </li>
                </ul>
                <p v-else class="mt-1 text-xs text-gray-600 dark:text-gray-300">{{ t('update.generic_note') }}</p>
                <div class="mt-3 flex flex-wrap gap-2">
                    <button type="button" @click="$root.applyAppUpdate()" :disabled="$root.appUpdateApplying"
                        class="px-3 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 disabled:opacity-60 transition">
                        {{ $root.appUpdateApplying ? t('update.applying') : t('update.apply') }}
                    </button>
                    <button type="button" @click="$root.dismissAppUpdate()" :disabled="$root.appUpdateApplying"
                        class="px-3 py-2 rounded-lg text-gray-600 dark:text-gray-300 text-xs font-bold hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-60 transition">
                        {{ t('update.later') }}
                    </button>
                </div>
            </div>
        </div>
    </section>
</div>

<!-- ============ Bottom Navigation Bar ============ -->
<div class="bottom-nav" v-if="navVisible">
    <div class="bottom-nav-inner">
        <template v-for="item in navItems" :key="item.key">

            <!-- الإعدادات + زر + العائم فوقه (يمين الشاشة في RTL) -->
            <div v-if="item.key === 'settings'" class="nav-slot">
                <a class="bottom-nav-item" :class="{ active: page === 'settings' }" :href="item.href"
                    @click.prevent="go(item.href)">
                    <i class="fas" :class="item.icon"></i>
                    <span class="nav-label">{{ t(item.labelKey) }}</span>
                </a>

                <template v-if="fabEnabled">
                    <button type="button" class="fab-float" :class="{ 'rotate-45': fabMenuOpen && !$root.selectionMode }"
                        :aria-label="page === 'tasks' ? t('nav.new_task') : ($root.selectionMode ? t('selection.actions') : t('nav.quick_actions'))" @click.stop="onFabClick()">
                        <span v-if="!fabMenuOpen" class="fab-pulse"></span>
                        <i class="fas" :class="$root.selectionMode ? 'fa-ellipsis-v' : 'fa-plus'"></i>
                    </button>
                    <div v-if="fabMenuOpen && !$root.selectionMode" class="fab-action-menu" @click.stop>
                        <button v-for="act in fabActions" :key="act.id" type="button" class="fab-action-item"
                            @click="onFabAction(act)">
                            <span class="fab-action-icon bg-gradient-to-br" :class="act.gradient">
                                <i class="fas" :class="act.icon"></i>
                            </span>
                            <span class="fab-action-label">{{ t(act.labelKey) }}</span>
                        </button>
                    </div>
                    <div v-if="fabMenuOpen && $root.selectionMode" class="fab-action-menu" @click.stop>
                        <button type="button" class="fab-action-item" @click="$root.requestDeleteSelected()">
                            <span class="fab-action-icon bg-gradient-to-br from-red-500 to-rose-600"><i class="fas fa-trash-alt"></i></span>
                            <span class="fab-action-label">{{ t('selection.delete') }}</span>
                        </button>
                        <button type="button" class="fab-action-item" @click="$root.openBulkStatusModal()">
                            <span class="fab-action-icon bg-gradient-to-br from-blue-500 to-indigo-600"><i class="fas fa-exchange-alt"></i></span>
                            <span class="fab-action-label">{{ t('selection.change_status') }}</span>
                        </button>
                        <button type="button" class="fab-action-item" @click="$root.exitParcelSelection()">
                            <span class="fab-action-icon bg-gradient-to-br from-gray-500 to-gray-700"><i class="fas fa-times"></i></span>
                            <span class="fab-action-label">{{ t('selection.cancel') }}</span>
                        </button>
                    </div>
                </template>
            </div>

            <!-- المهام -->
            <div v-else-if="item.key === 'tasks'" class="nav-slot">
                <a class="bottom-nav-item" :class="{ active: page === 'tasks' }" :href="item.href"
                    @click.prevent="go(item.href)">
                    <i class="fas" :class="item.icon"></i>
                    <span class="nav-label">{{ t(item.labelKey) }}</span>
                    <span v-if="pendingTasks > 0" class="nav-badge">{{ pendingTasks > 99 ? '99+' : pendingTasks }}</span>
                </a>
            </div>

            <!-- الرئيسية (أيقونة كبيرة داخل قوس يرتفع فوق البار) -->
            <div v-else-if="item.key === 'home'" class="nav-slot nav-slot-home">
                <a class="bottom-nav-item bottom-nav-item-home" :class="{ active: page === 'home' }" :href="item.href"
                    @click.prevent="go(item.href)">
                    <span class="nav-home-arc">
                        <i class="fas" :class="item.icon"></i>
                    </span>
                    <span class="nav-label">{{ t(item.labelKey) }}</span>
                </a>
            </div>

            <!-- ياليدين -->
            <div v-else-if="item.key === 'yalidine'" class="nav-slot">
                <button type="button" class="bottom-nav-item" :class="{ active: showYalidineMenu }"
                    @click.stop="toggleYalidine()">
                    <i class="fas" :class="item.icon"></i>
                    <span class="nav-label">{{ t(item.labelKey) }}</span>
                </button>
                <div v-if="showYalidineMenu" class="yalidine-dropdown" @click.stop>
                    <a v-for="link in yalidineLinks" :key="link.href" :href="link.href" target="_blank"
                        rel="noopener" class="yalidine-dropdown-item" :class="[link.color, link.hover]"
                        @click="showYalidineMenu = false">
                        <i class="fas" :class="link.icon"></i>
                        <span>{{ t(link.labelKey) }}</span>
                    </a>
                </div>
            </div>

            <!-- الأرشيف (يفتح صفحة الأرشيف مباشرة) -->
            <div v-else-if="item.key === 'archive'" class="nav-slot">
                <a class="bottom-nav-item" :class="{ active: page === 'archive' }" :href="item.href"
                    @click.prevent="go(item.href)">
                    <i class="fas" :class="item.icon"></i>
                    <span class="nav-label">{{ t(item.labelKey) }}</span>
                </a>
            </div>
        </template>
    </div>
</div>

<!-- Click-away overlays -->
<div v-if="showTopMenu" @click="showTopMenu = false" class="fixed inset-0 z-30"></div>
<div v-if="showYalidineMenu" @click="showYalidineMenu = false" class="fixed inset-0 z-40"></div>
<div v-if="showFabMenu || showSelectionActions" @click="showFabMenu = false; showSelectionActions = false; showYalidineMenu = false" class="fixed inset-0 z-[35]"></div>

<!-- ============ Notifications Panel ============ -->
<div v-if="showNotificationsPanel"
    class="fixed inset-0 z-50 bg-black/20 backdrop-blur-sm flex items-start justify-center pt-16"
    @click="showNotificationsPanel = false">
    <div class="w-full mx-3 max-w-md max-h-[70vh] overflow-hidden rounded-2xl glass-panel border border-gray-200 dark:border-gray-700 shadow-2xl"
        @click.stop>
        <div class="bg-gradient-to-r from-amber-500 to-orange-500 p-4">
            <div class="flex items-center justify-between">
                <h3 class="text-lg font-bold text-white flex items-center gap-2">
                    <i class="fas fa-bell"></i>
                    {{ t('notifications.title') }}
                </h3>
                <div class="flex items-center gap-2">
                    <button v-if="notifications.length > 0" @click="clearAllNotifications"
                        class="text-white/80 hover:text-white text-xs">
                        {{ t('notifications.clear_all') }}
                    </button>
                    <button @click="showNotificationsPanel = false"
                        class="w-8 h-8 rounded-lg bg-white/20 hover:bg-white/30 flex items-center justify-center text-white">
                        <i class="fas fa-times"></i>
                    </button>
                </div>
            </div>
        </div>

        <div class="max-h-80 overflow-y-auto">
            <div v-if="notifications.length === 0" class="p-8 text-center">
                <div class="w-16 h-16 rounded-full bg-gray-100 dark:bg-gray-700 flex items-center justify-center mx-auto mb-4">
                    <i class="fas fa-bell-slash text-2xl text-gray-400"></i>
                </div>
                <p class="text-gray-500 dark:text-gray-400">{{ t('notifications.empty') }}</p>
            </div>

            <div v-for="notif in notifications" :key="notif.id"
                class="p-4 border-b border-gray-100 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800/50 transition cursor-pointer"
                :class="{ 'bg-amber-50/50 dark:bg-amber-900/20': !notif.read }"
                @click="goToNotificationParcel(notif)">
                <div class="flex items-start gap-3">
                    <div class="w-10 h-10 rounded-full flex items-center justify-center flex-shrink-0"
                        :class="notif.type === 'task' ? 'bg-blue-100 dark:bg-blue-900/50' : 'bg-amber-100 dark:bg-amber-900/50'">
                        <i class="fas"
                            :class="notif.type === 'task' ? 'fa-list-check text-blue-600 dark:text-blue-400' : 'fa-bell text-amber-600 dark:text-amber-400'"></i>
                    </div>
                    <div class="flex-1 min-w-0">
                        <div class="font-bold text-gray-800 dark:text-gray-100 text-sm">
                            {{ notif.title }}
                        </div>
                        <p class="text-gray-600 dark:text-gray-300 text-sm truncate">
                            {{ notif.message }}
                        </p>
                        <span class="text-xs text-gray-400">{{ formatNotificationTime(notif.time) }}</span>
                    </div>
                    <button @click.stop="deleteNotification(notif.id)" class="text-gray-400 hover:text-red-500 p-1">
                        <i class="fas fa-times text-xs"></i>
                    </button>
                </div>
            </div>
        </div>

        <div class="p-3 border-t border-gray-200 dark:border-gray-700">
            <button @click="showNotificationHistory = true; showNotificationsPanel = false"
                class="w-full py-2 text-center text-sm text-gray-500 dark:text-gray-400 hover:text-red-500 transition flex items-center justify-center gap-2">
                <i class="fas fa-history"></i>
                {{ t('notifications.history') }}
            </button>
        </div>
    </div>
</div>

<!-- ============ Notification History Modal ============ -->
<div v-if="showNotificationHistory"
    class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
    @click="showNotificationHistory = false">
    <div class="modal-glass rounded-2xl w-full max-w-md overflow-hidden flex flex-col" style="max-height: 80vh" @click.stop>
        <div class="bg-gradient-to-r from-gray-600 to-gray-700 p-4 sticky top-0">
            <div class="flex items-center justify-between">
                <h3 class="text-lg font-bold text-white flex items-center gap-2">
                    <i class="fas fa-history"></i>
                    {{ t('notifications.history') }}
                </h3>
                <div class="flex items-center gap-2">
                    <button v-if="notifications.length > 0" @click="clearAllNotifications"
                        class="text-white/80 hover:text-white text-xs">
                        {{ t('notifications.clear_all') }}
                    </button>
                    <button @click="showNotificationHistory = false"
                        class="w-8 h-8 rounded-lg bg-white/20 hover:bg-white/30 flex items-center justify-center text-white">
                        <i class="fas fa-times"></i>
                    </button>
                </div>
            </div>
        </div>

        <div class="flex-1 overflow-y-auto">
            <div v-if="notifications.length === 0" class="p-8 text-center">
                <div class="w-16 h-16 rounded-full bg-gray-100 dark:bg-gray-700 flex items-center justify-center mx-auto mb-4">
                    <i class="fas fa-bell-slash text-2xl text-gray-400"></i>
                </div>
                <p class="text-gray-500 dark:text-gray-400">{{ t('notifications.history_empty') }}</p>
            </div>

            <div v-for="notif in notifications" :key="notif.id"
                class="p-4 border-b border-gray-100 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800/50 transition"
                :class="{ 'bg-amber-50/50 dark:bg-amber-900/20': !notif.read }">
                <div class="flex items-start gap-3">
                    <div class="w-10 h-10 rounded-full flex items-center justify-center flex-shrink-0"
                        :class="notif.type === 'task' ? 'bg-blue-100 dark:bg-blue-900/50' : 'bg-amber-100 dark:bg-amber-900/50'">
                        <i class="fas"
                            :class="notif.type === 'task' ? 'fa-list-check text-blue-600 dark:text-blue-400' : 'fa-bell text-amber-600 dark:text-amber-400'"></i>
                    </div>
                    <div class="flex-1 min-w-0">
                        <div class="font-bold text-gray-800 dark:text-gray-100 text-sm">{{ notif.title }}</div>
                        <p class="text-gray-600 dark:text-gray-300 text-sm">{{ notif.message }}</p>
                        <div class="flex items-center gap-2 mt-1">
                            <span class="text-xs text-gray-400">{{ formatNotificationTime(notif.time) }}</span>
                            <span v-if="notif.tracking"
                                class="text-xs bg-gray-200 dark:bg-gray-700 px-2 py-0.5 rounded font-mono">{{ notif.tracking }}</span>
                        </div>
                    </div>
                    <button @click="deleteNotification(notif.id)" class="text-gray-400 hover:text-red-500 p-1">
                        <i class="fas fa-times text-xs"></i>
                    </button>
                </div>
            </div>
        </div>

        <div class="p-4 border-t border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 flex-shrink-0">
            <button @click="showNotificationHistory = false"
                class="w-full py-3 bg-gradient-to-r from-gray-600 to-gray-700 text-white rounded-xl font-bold hover:opacity-90 transition">
                {{ t('common.close') }}
            </button>
        </div>
    </div>
</div>

<!-- ============ Parcel / Archive History Modal (مشترك) ============ -->
<div v-if="showHistoryModal"
    class="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
    @click="showHistoryModal = false">
    <div class="modal-glass rounded-2xl w-full max-w-md overflow-hidden" @click.stop>
        <div class="bg-gradient-to-r from-red-600 via-red-500 to-rose-600 p-4">
            <div class="flex items-center justify-between">
                <div class="flex items-center gap-3">
                    <div class="w-10 h-10 rounded-xl bg-white/20 backdrop-blur-md flex items-center justify-center">
                        <i class="fas fa-history text-white"></i>
                    </div>
                    <div>
                        <h2 class="text-lg font-bold text-white">{{ t('history.title') }}</h2>
                        <p class="text-xs text-white/70">{{ t('history.sub') }}</p>
                    </div>
                </div>
                <button @click="showHistoryModal = false"
                    class="w-9 h-9 rounded-xl bg-white/15 hover:bg-white/25 flex items-center justify-center transition text-white">
                    <i class="fas fa-times"></i>
                </button>
            </div>
        </div>

        <div v-if="currentHistory && currentHistory.length" class="p-4 space-y-3 max-h-[60vh] overflow-y-auto">
            <div class="space-y-3">
                <template v-for="(event, index) in currentHistory" :key="index">
                    <div class="glass-panel p-4 rounded-2xl border border-gray-200 dark:border-gray-700">
                        <div class="flex items-center justify-between gap-3 mb-3">
                            <div class="flex items-center gap-3">
                                <div class="w-10 h-10 rounded-full bg-gradient-to-br from-amber-400 to-orange-500 flex items-center justify-center flex-shrink-0">
                                    <i class="fas fa-flag text-white text-sm"></i>
                                </div>
                                <div>
                                    <div class="text-xs text-gray-500 dark:text-gray-400 font-semibold">{{ t('history.status') }}</div>
                                    <div class="text-base font-bold text-gray-800 dark:text-white">{{ statusLabel(event.status) }}</div>
                                </div>
                            </div>
                            <div class="text-[11px] text-gray-500 dark:text-gray-400">
                                {{ formatDate(event.statusUpdatedAt || event.lastUpdate) }}
                            </div>
                        </div>
                        <div class="grid grid-cols-2 gap-3">
                            <div v-if="event.tag"
                                class="glass-panel p-3 rounded-2xl bg-purple-50 dark:bg-purple-900/20 text-purple-700 dark:text-purple-300">
                                <div class="text-[11px] font-semibold mb-1">{{ t('history.tag') }}</div>
                                <div class="font-bold">@{{ event.tag }}</div>
                            </div>
                            <div v-if="event.notes"
                                class="glass-panel p-3 rounded-2xl bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-300">
                                <div class="text-[11px] font-semibold mb-1">{{ t('history.notes') }}</div>
                                <div class="text-sm leading-relaxed">{{ event.notes }}</div>
                            </div>
                        </div>
                        <div v-if="event.location && (event.location.address || event.location.mapsUrl)"
                            class="mt-3 p-3 rounded-2xl bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-300">
                            <div class="text-[11px] font-semibold mb-1">{{ t('history.location') }}</div>
                            <div class="text-sm font-bold">{{ getLocationDisplay(event) }}</div>
                            <div v-if="getLocationMeta(event)" class="text-[11px] text-gray-500 dark:text-gray-400 mt-1">
                                {{ getLocationMeta(event) }}
                            </div>
                        </div>
                    </div>
                </template>
            </div>
        </div>

        <div v-else class="p-8 text-center">
            <div class="w-16 h-16 rounded-full bg-gray-100 dark:bg-gray-700 flex items-center justify-center mx-auto mb-4">
                <i class="fas fa-inbox text-2xl text-gray-400"></i>
            </div>
            <p class="text-gray-500 dark:text-gray-400">{{ t('history.empty') }}</p>
        </div>

        <div class="p-4 border-t border-gray-200 dark:border-gray-700">
            <button @click="showHistoryModal = false"
                class="w-full bg-gradient-to-r from-red-600 to-rose-600 text-white py-3 rounded-xl font-bold hover:opacity-90 transition shadow-lg">
                {{ t('common.close') }}
            </button>
        </div>
    </div>
</div>

<!-- ============ Multi-piece Modal (مشترك) ============ -->
<div v-if="showMultiPieceModal && multiPieceModalParcel"
    class="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
    @click="closeMultiPieceModal">
    <div class="modal-glass rounded-2xl w-full max-w-md p-5 max-h-[80vh] flex flex-col" @click.stop>
        <div class="flex items-center justify-between mb-4">
            <h3 class="text-lg font-bold text-gray-800 dark:text-white flex items-center gap-2">
                <i class="fas fa-layer-group text-indigo-500"></i>
                {{ t('multipiece.title') }}
            </h3>
            <button @click="closeMultiPieceModal" class="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200">
                <i class="fas fa-times"></i>
            </button>
        </div>
        <div class="mb-4">
            <div class="text-xs text-gray-500 dark:text-gray-400 mb-1">{{ t('multipiece.group_code') }}</div>
            <div class="flex items-center gap-2 bg-blue-600 text-white px-3 py-1.5 rounded-lg text-sm font-mono font-bold w-fit cursor-pointer hover:bg-blue-500 transition"
                @click="copyTracking(multiPieceModalParcel.tracking)" :title="t('multipiece.copy_group')">
                <i class="fas fa-copy text-[10px] opacity-60"></i>
                {{ multiPieceModalParcel.tracking }}
            </div>
            <div v-if="multiPieceModalParcel.receiver" class="text-sm font-bold text-gray-800 dark:text-gray-100 mt-2">
                {{ multiPieceModalParcel.receiver }}
            </div>
            <div v-if="multiPieceModalParcel.amount" class="text-xs text-gray-500 dark:text-gray-400 mt-1">
                {{ t('multipiece.amount') }} {{ formatCurrency(multiPieceModalParcel.amount) }}
            </div>
        </div>
        <div class="overflow-y-auto max-h-[45vh] space-y-2 mb-4">
            <div v-for="(sub, idx) in multiPieceModalParcel.subTrackings" :key="idx"
                class="glass-panel rounded-xl p-3 flex items-center gap-3">
                <div class="w-9 h-9 rounded-xl bg-indigo-100 dark:bg-indigo-900/40 text-indigo-600 dark:text-indigo-300 flex flex-col items-center justify-center flex-shrink-0">
                    <span class="text-[9px] leading-none">{{ t('multipiece.piece') }}</span>
                    <span class="text-xs font-bold leading-tight">{{ sub.pieceIndex || (idx + 1) }}/{{ multiPieceModalParcel.piecesCount || multiPieceModalParcel.subTrackings.length }}</span>
                </div>
                <div class="min-w-0 flex-1">
                    <div class="font-mono font-bold text-gray-800 dark:text-gray-100 text-sm truncate">{{ sub.tracking }}</div>
                    <div v-if="sub.pin" class="text-[11px] text-gray-500 dark:text-gray-400">
                        PIN: <span class="font-mono">{{ sub.pin }}</span>
                    </div>
                </div>
                <button @click="copyTracking(sub.tracking)" :title="t('multipiece.copy_sub')"
                    class="w-8 h-8 rounded-lg bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-300 hover:text-white hover:bg-indigo-500 transition flex items-center justify-center flex-shrink-0">
                    <i class="fas fa-copy text-xs"></i>
                </button>
            </div>
            <div v-if="!multiPieceModalParcel.subTrackings || multiPieceModalParcel.subTrackings.length === 0"
                class="text-center py-6 text-gray-400 dark:text-gray-500 text-sm">
                {{ t('multipiece.no_subs') }}
            </div>
        </div>
        <div class="flex gap-2">
            <button @click="copyAllSubTrackings"
                class="flex-1 px-4 py-3 rounded-xl bg-indigo-500 text-white font-bold text-xs hover:bg-indigo-600 transition flex items-center justify-center gap-2">
                <i class="fas fa-copy text-xs"></i>
                {{ t('multipiece.copy_all') }}
            </button>
            <button @click="openYalidine(multiPieceModalParcel.tracking, multiPieceModalParcel)"
                class="flex-1 px-4 py-3 rounded-xl bg-orange-500 text-white font-bold text-xs hover:bg-orange-600 transition flex items-center justify-center gap-2">
                <i class="fas fa-box text-xs"></i>
                {{ t('parcel.open_yalidine') }}
            </button>
        </div>
    </div>
</div>

<!-- ============ Toasts ============ -->
<div class="fixed bottom-28 left-1/2 -translate-x-1/2 z-[100] flex flex-col gap-2 w-full max-w-[90%] pointer-events-none">
    <transition-group name="toast">
        <div v-for="toast in toasts" :key="toast.id"
            class="px-4 py-3 rounded-2xl shadow-xl flex items-center gap-3 pointer-events-auto animate-toast-in"
            :class="{
                'bg-gray-800/90 text-white': toast.type === 'info',
                'bg-green-600/90 text-white': toast.type === 'success',
                'bg-red-600/90 text-white': toast.type === 'error',
                'bg-amber-500/90 text-white': toast.type === 'warning'
            }">
            <i class="fas" :class="{
                'fa-info-circle': toast.type === 'info',
                'fa-check-circle': toast.type === 'success',
                'fa-exclamation-circle': toast.type === 'error',
                'fa-exclamation-triangle': toast.type === 'warning'
            }"></i>
            <span class="text-sm font-bold">{{ toast.message }}</span>
        </div>
    </transition-group>
</div>

<!-- ============ نافذة إنشاء/تعديل المهمة (مشتركة في كل الصفحات) ============ -->
<div v-if="showTaskComposer"
    class="fixed inset-0 z-[150] flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm"
    @click.self="closeComposer">
    <div class="modal-glass rounded-t-3xl sm:rounded-3xl w-full sm:max-w-lg max-h-[92vh] flex flex-col"
        @click.stop>
        <!-- Header -->
        <div class="flex items-center justify-between p-4 border-b border-gray-200 dark:border-gray-700 flex-shrink-0">
            <h3 class="text-lg font-bold text-gray-800 dark:text-white flex items-center gap-2">
                <i class="fas" :class="isEditing ? 'fa-pen' : 'fa-plus'"
                    :style="{ color: isEditing ? '#f59e0b' : '#3b82f6' }"></i>
                {{ composerTitle }}
            </h3>
            <button @click="closeComposer"
                class="w-8 h-8 rounded-full bg-gray-100 dark:bg-gray-700 flex items-center justify-center text-gray-500 dark:text-gray-300 hover:text-red-500 transition">
                <i class="fas fa-times"></i>
            </button>
        </div>

        <!-- Body -->
        <div class="p-4 space-y-4 overflow-y-auto">
            <div>
                <label class="block text-sm font-semibold text-gray-600 dark:text-gray-300 mb-2">{{ t('task_composer.title_label') }}</label>
                <!-- العنوان: حقل حر + قائمة عناوين يحفظها المستخدم -->
                <div class="flex items-center gap-2">
                    <input v-model="draft.title" @input="onTitleInput" type="text"
                        :placeholder="t('task_composer.title_placeholder')"
                        class="flex-1 min-w-0 p-3 rounded-xl glass-input text-gray-800 dark:text-white outline-none focus:ring-2 focus:ring-blue-500">
                    <button type="button" @click="toggleTitlePicker"
                        :aria-label="t('task_composer.title_list')" :title="t('task_composer.title_list')"
                        class="w-12 h-12 flex-shrink-0 rounded-xl glass-input flex items-center justify-center transition"
                        :class="showTitlePicker
                            ? 'text-blue-600 dark:text-blue-400 ring-2 ring-blue-500/40'
                            : 'text-gray-400 hover:text-blue-600 dark:hover:text-blue-400'">
                        <i class="fas" :class="showTitlePicker ? 'fa-chevron-up' : 'fa-list'"></i>
                    </button>
                </div>

                <div v-if="showTitlePicker"
                    class="mt-2 glass-panel rounded-xl overflow-hidden border border-gray-200 dark:border-gray-700">
                    <!-- إضافة العنوان المكتوب إلى القائمة -->
                    <button v-if="canAddCurrentTitle" type="button" @click="addCurrentTitle"
                        class="w-full p-3 text-start bg-blue-50 dark:bg-blue-900/20 border-b border-blue-100 dark:border-blue-900/40 hover:bg-blue-100 dark:hover:bg-blue-900/40 transition flex items-center gap-2">
                        <i class="fas fa-plus text-blue-600 dark:text-blue-400 text-xs"></i>
                        <span class="text-sm font-bold text-blue-700 dark:text-blue-300 truncate">
                            {{ t('task_composer.title_add') }} «{{ draft.title }}»
                        </span>
                    </button>

                    <div class="max-h-56 overflow-y-auto">
                        <div v-if="titleOptions.length === 0" class="p-4 text-center">
                            <p class="text-sm font-bold text-gray-500 dark:text-gray-400">
                                {{ t('task_composer.title_empty') }}
                            </p>
                            <p class="text-xs text-gray-400 mt-1">{{ t('task_composer.title_empty_hint') }}</p>
                        </div>

                        <div v-for="title in titleOptions" :key="title"
                            class="border-b border-gray-100 dark:border-gray-700 last:border-b-0">
                            <!-- تأكيد حذف العنوان (خطوتان لحماية القائمة) -->
                            <div v-if="titlePendingDelete === title" class="p-3 bg-red-50 dark:bg-red-900/20">
                                <p class="text-xs font-bold text-red-700 dark:text-red-300">
                                    <i class="fas fa-triangle-exclamation"></i>
                                    {{ t('task_composer.title_delete_confirm') }}
                                </p>
                                <p class="text-[11px] text-red-600/80 dark:text-red-300/80 mt-1">
                                    {{ t('task_composer.title_delete_hint') }}
                                </p>
                                <div class="flex gap-2 mt-2">
                                    <button type="button" @click="cancelDeleteTitle"
                                        class="flex-1 py-1.5 rounded-lg text-xs font-bold text-gray-600 dark:text-gray-300 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-700 transition">
                                        {{ t('common.cancel') }}
                                    </button>
                                    <button type="button" @click="confirmDeleteTitle(title)"
                                        class="flex-1 py-1.5 rounded-lg text-xs font-bold bg-red-600 text-white hover:bg-red-700 transition">
                                        {{ t('common.delete') }}
                                    </button>
                                </div>
                            </div>

                            <div v-else class="flex items-center gap-2 p-2.5">
                                <button type="button" @click="pickTitle(title)"
                                    class="flex-1 min-w-0 text-start flex items-center gap-2 px-1 py-1 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-700/40 transition">
                                    <i class="fas fa-list-check text-blue-500 text-xs flex-shrink-0"></i>
                                    <span class="text-sm font-bold text-gray-800 dark:text-gray-100 truncate">{{ title }}</span>
                                </button>
                                <button type="button" @click.stop="requestDeleteTitle(title)"
                                    :aria-label="t('task_composer.title_delete')" :title="t('task_composer.title_delete')"
                                    class="w-7 h-7 rounded-lg flex items-center justify-center text-gray-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/30 transition flex-shrink-0">
                                    <i class="fas fa-trash-alt text-xs"></i>
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <div class="grid grid-cols-2 gap-3">
                <div>
                    <label class="block text-sm font-semibold text-gray-600 dark:text-gray-300 mb-2">
                        <i class="fas fa-calendar-day text-gray-400"></i>
                        {{ t('task_composer.date') }}
                    </label>
                    <input v-model="draft.dueDate" type="date"
                        class="w-full p-3 rounded-xl glass-input text-gray-800 dark:text-white outline-none focus:ring-2 focus:ring-blue-500" />
                </div>
                <div>
                    <label class="block text-sm font-semibold text-gray-600 dark:text-gray-300 mb-2">
                        <i class="fas fa-clock text-gray-400"></i>
                        {{ t('task_composer.time') }}
                    </label>
                    <input v-model="draft.dueTime" type="time"
                        class="w-full p-3 rounded-xl glass-input text-gray-800 dark:text-white outline-none focus:ring-2 focus:ring-blue-500" />
                </div>
            </div>

            <div>
                <label class="block text-sm font-semibold text-gray-600 dark:text-gray-300 mb-2">{{ t('task_composer.notes') }}</label>
                <textarea v-model="draft.notes" rows="2" :placeholder="t('task_composer.notes_placeholder')"
                    class="w-full p-3 rounded-xl glass-input text-gray-800 dark:text-white outline-none focus:ring-2 focus:ring-blue-500 resize-none"></textarea>
            </div>

            <!-- ربط بطرد -->
            <div>
                <label class="block text-sm font-semibold text-gray-600 dark:text-gray-300 mb-2">
                    <i class="fas fa-box text-gray-400"></i>
                    {{ t('task_composer.linked_parcel') }}
                </label>
                <div v-if="hasParcelLink"
                    class="flex items-center gap-2 p-3 rounded-xl bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800/50">
                    <i class="fas fa-box text-blue-600 dark:text-blue-400"></i>
                    <div class="flex-1 min-w-0">
                        <div class="font-mono font-bold text-sm text-blue-700 dark:text-blue-300 truncate">
                            {{ linkedParcel ? linkedParcel.tracking : draft.tracking }}
                        </div>
                        <div v-if="linkedParcel && linkedParcel.receiver"
                            class="text-xs text-gray-600 dark:text-gray-400 truncate">
                            {{ linkedParcel.receiver }}
                        </div>
                        <div v-else-if="!linkedParcel"
                            class="text-xs text-amber-600 dark:text-amber-400 truncate">
                            {{ t('task_composer.tracking_missing') }}
                        </div>
                    </div>
                    <button @click="clearParcelLink"
                        class="w-7 h-7 rounded-lg text-gray-400 hover:text-red-500 transition flex-shrink-0">
                        <i class="fas fa-times"></i>
                    </button>
                </div>
                <button v-else type="button" @click="toggleParcelPicker"
                    class="w-full py-3 rounded-xl glass-input text-gray-500 dark:text-gray-400 text-sm font-bold hover:border-blue-300 transition flex items-center justify-center gap-2">
                    <i class="fas fa-link"></i>
                    {{ t('task_composer.link_button') }}
                </button>

                <div v-if="showParcelPicker" class="mt-2 glass-panel rounded-xl overflow-hidden">
                    <div class="p-2 border-b border-gray-200 dark:border-gray-700">
                        <input v-model="linkParcelQuery" type="text"
                            :placeholder="t('task_composer.search_placeholder')"
                            class="w-full p-2.5 rounded-lg bg-gray-100 dark:bg-gray-800 text-sm text-gray-800 dark:text-white outline-none focus:ring-2 focus:ring-blue-500" />
                    </div>
                    <button v-if="trackingNotInParcels" type="button" @click="linkParcelCustom"
                        class="w-full p-3 text-start border-b border-blue-100 dark:border-blue-900/40 bg-blue-50 dark:bg-blue-900/20 hover:bg-blue-100 dark:hover:bg-blue-900/40 transition flex items-center gap-2">
                        <div class="min-w-0 flex-1">
                            <div class="font-mono font-bold text-sm text-blue-700 dark:text-blue-300 truncate">
                                {{ trackingNotInParcels }}
                            </div>
                            <div class="text-xs text-blue-600 dark:text-blue-400 truncate">
                                {{ t('task_composer.not_in_list') }}
                            </div>
                        </div>
                        <i class="fas fa-link text-blue-500 text-xs flex-shrink-0"></i>
                    </button>
                    <div class="max-h-52 overflow-y-auto">
                        <div v-if="parcelOptions.length === 0 && !trackingNotInParcels"
                            class="p-4 text-center text-gray-400 text-sm">
                            {{ t('task_composer.no_match') }}
                        </div>
                        <button v-for="p in parcelOptions" :key="p.id" type="button" @click="pickParcel(p)"
                            class="w-full p-3 text-start border-b border-gray-100 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800/50 transition flex items-center gap-2">
                            <div class="min-w-0 flex-1">
                                <div class="font-mono font-bold text-sm text-gray-800 dark:text-gray-100 truncate">
                                    {{ p.tracking }}
                                </div>
                                <div class="text-xs text-gray-500 dark:text-gray-400 truncate">
                                    {{ p.receiver || t('task_composer.no_name') }}
                                </div>
                            </div>
                            <i class="fas text-gray-300 text-xs flex-shrink-0"
                                :class="rtlIcon('fa-chevron-left', 'fa-chevron-right')"></i>
                        </button>
                    </div>
                </div>
            </div>
        </div>

        <!-- Footer -->
        <div class="p-4 border-t border-gray-200 dark:border-gray-700 flex gap-2 flex-shrink-0">
            <button @click="closeComposer"
                class="flex-1 px-4 py-3 rounded-xl text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 font-bold transition">
                {{ t('common.cancel') }}
            </button>
            <button @click="saveTask" :disabled="!canSaveTask"
                class="flex-1 px-4 py-3 rounded-xl bg-gradient-to-r from-blue-600 to-blue-700 text-white rounded-xl font-bold shadow-lg transition"
                :class="canSaveTask ? 'hover:opacity-90' : 'opacity-50 cursor-not-allowed'">
                {{ isEditing ? t('task_composer.save_edit') : t('common.add') }}
            </button>
        </div>
    </div>
</div>
`;

    const SwipexShell = {
        name: "SwipexShell",
        template: ShellTemplate,
        computed: {
            page() {
                return this.$root.appPage;
            },
            appUpdateVersion() {
                return (this.$root.appUpdateInfo && this.$root.appUpdateInfo.version) || '';
            },
            appUpdateNotes() {
                const info = this.$root.appUpdateInfo || {};
                const language = (this.$root.settings && this.$root.settings.language) || 'ar';
                const notes = info.notes || {};
                return notes[language] || notes.ar || [];
            },
            // --- أعلام الحالة المشتركة (قابلة للقراءة والكتابة عبر $root) ---
            showYalidineMenu: rootState("showYalidineMenu"),
            showFabMenu: rootState("showFabMenu"),
            showSelectionActions: rootState("showSelectionActions"),
            showTopMenu: rootState("showTopMenu"),
            showNotificationsPanel: rootState("showNotificationsPanel"),
            showNotificationHistory: rootState("showNotificationHistory"),
            showHistoryModal: rootState("showHistoryModal"),
            showMultiPieceModal: rootState("showMultiPieceModal"),
            multiPieceModalParcel: rootState("multiPieceModalParcel"),
            currentHistory: rootState("currentHistory"),
            // --- نافذة المهمة (نظام المهام على $root) ---
            showTaskComposer: rootState("showTaskComposer"),
            linkParcelQuery: rootState("linkParcelQuery"),
            showParcelPicker: rootState("showParcelPicker"),
            draft: rootState("draft"),
            // --- قائمة العناوين المحفوظة ---
            showTitlePicker: rootState("showTitlePicker"),
            titlePendingDelete: rootState("titlePendingDelete"),
            taskTitles() {
                return Array.isArray(this.$root.taskTitles) ? this.$root.taskTitles : [];
            },
            // فلترة العناوين بحسب ما كُتب في الحقل.
            // إن كان المكتوب عنواناً محفوظاً نعرض القائمة كاملة (لا فلترة مربكة).
            titleOptions() {
                const list = this.taskTitles;
                const raw = String((this.draft && this.draft.title) || "").replace(/\s+/g, " ").trim();
                if (!raw) return list;
                const q = raw.toLowerCase();
                if (list.some((title) => title.toLowerCase() === q)) return list;
                return list.filter((title) => title.toLowerCase().indexOf(q) !== -1);
            },
            // هل يمكن إضافة العنوان المكتوب الآن إلى القائمة؟
            canAddCurrentTitle() {
                const raw = String((this.draft && this.draft.title) || "").replace(/\s+/g, " ").trim();
                if (!raw) return false;
                const key = raw.toLowerCase();
                return !this.taskTitles.some((title) => title.toLowerCase() === key);
            },
            linkedParcel() {
                return this.$root.linkedParcel || null;
            },
            parcelOptions() {
                return this.$root.parcelOptions || [];
            },
            hasParcelLink() {
                return this.$root.hasParcelLink || false;
            },
            trackingNotInParcels() {
                return this.$root.trackingNotInParcels || "";
            },
            canSaveTask() {
                return String((this.draft && this.draft.title) || "").trim() !== "";
            },
            isEditing() {
                return !!this.$root.editingTaskId;
            },
            composerTitle() {
                return this.$root.composerTitle || this.t('task_composer.new_title');
            },
            navItems() {
                return NAV_ITEMS;
            },
            yalidineLinks() {
                return YALIDINE_LINKS;
            },
            fabActions() {
                if (this.page === "archive") {
                    return FAB_ACTIONS_ARCHIVE;
                }
                return FAB_ACTIONS_HOME.filter(
                    (a) => !a.requiresFlag || this.$root.settings[a.requiresFlag]
                );
            },
            // زر + العائم يفتح قائمة إجراءات في الرئيسية والأرشيف، وينشئ مهمة في صفحة المهام
            fabEnabled() {
                return this.page === "home" || this.page === "tasks" || this.page === "archive";
            },
            fabMenuOpen() {
                return (this.page === "home" || this.page === "archive") &&
                    (this.showFabMenu === true || (this.page === "home" && this.$root.selectionMode && this.$root.showSelectionActions));
            },
            pendingTasks() {
                const list = this.$root.tasks || [];
                return global.taskStore ? global.taskStore.pendingCount(list) : 0;
            },
            notifications() {
                return this.$root.notifications || [];
            },
            unread() {
                return this.notifications.filter((n) => !n.read).length;
            },
            toasts() {
                return this.$root.toasts || [];
            },
            // نفس شرط الإخفاء القديم، بدون إخفاء الشريط عند فتح الإشعارات
            navVisible() {
                const r = this.$root;
                return !(
                    r.focusModeActive || r.showGuide || r.showDashboard || r.showBulkSmsModal ||
                    r.showAddModal || r.showEditModal || r.showImportSummary || r.showHistoryModal ||
                    r.showReminderPicker || r.showNotificationHistory ||
                    r.showNoteModal || r.favInfoParcelId || r.showCustomerHistory || r.showMultiPieceModal
                );
            },
        },
        methods: {
            ...I18N_METHODS,
            // تنقل داخل التطبيق بدون إعادة تحميل الصفحة (يرجع للمواقع القديمة عند الفشل)
            go(url) {
                if (this.$root && typeof this.$root.navigate === "function") {
                    this.$root.navigate(url);
                } else {
                    window.location.href = url;
                }
            },
            toggleYalidine() {
                const r = this.$root;
                r.showYalidineMenu = !r.showYalidineMenu;
                r.showFabMenu = false;
                r.showTopMenu = false;
                r.showNotificationsPanel = false;
            },
            toggleNotifications() {
                const r = this.$root;
                r.showNotificationsPanel = !r.showNotificationsPanel;
                r.showFabMenu = false;
                r.showYalidineMenu = false;
                r.showTopMenu = false;
            },
            onFabClick() {
                const r = this.$root;
                if (this.page === "tasks") {
                    // في صفحة المهام: زر + ينشئ مهمة مباشرة (لا يفتح صفحة المهام)
                    r.showFabMenu = false;
                    global.dispatchEvent(new CustomEvent("swipex:new-task"));
                    return;
                }
                if (this.page === "home" && r.selectionMode) {
                    r.showSelectionActions = !r.showSelectionActions;
                    r.showFabMenu = false;
                    r.showYalidineMenu = false;
                    r.showTopMenu = false;
                    r.showNotificationsPanel = false;
                    return;
                }
                r.showFabMenu = !r.showFabMenu;
                r.showYalidineMenu = false;
                r.showTopMenu = false;
                r.showNotificationsPanel = false;
            },
            onFabAction(act) {
                const r = this.$root;
                r.showFabMenu = false;
                if (act.click === "add-parcel") {
                    if (this.page === "home") r.showAddModal = true;
                    else this.go("index.html#add-parcel");
                    return;
                }
                const fn = r[act.run];
                if (typeof fn === "function") fn.call(r);
            },
            goToNotificationParcel(notif) {
                this.$root.showNotificationsPanel = false;
                if (this.$root.goToNotificationParcel) this.$root.goToNotificationParcel(notif);
            },
            clearAllNotifications() {
                if (this.$root.clearAllNotifications) this.$root.clearAllNotifications();
            },
            deleteNotification(id) {
                if (this.$root.deleteNotification) this.$root.deleteNotification(id);
            },
            formatNotificationTime(t) {
                return this.$root.formatNotificationTime ? this.$root.formatNotificationTime(t) : "";
            },
            formatCurrency(v) {
                return this.$root.formatCurrency ? this.$root.formatCurrency(v) : v;
            },
            formatDate(t) {
                return this.$root.formatDate ? this.$root.formatDate(t) : "";
            },
            getLocationDisplay(t) {
                return this.$root.getLocationDisplay ? this.$root.getLocationDisplay(t) : "";
            },
            getLocationMeta(t) {
                return this.$root.getLocationMeta ? this.$root.getLocationMeta(t) : "";
            },
            copyTracking(t) {
                if (this.$root.copyTracking) this.$root.copyTracking(t);
            },
            copyAllSubTrackings() {
                if (this.$root.copyAllSubTrackings) this.$root.copyAllSubTrackings();
            },
            openYalidine(t, p) {
                if (this.$root.openYalidine) this.$root.openYalidine(t, p);
            },
            closeMultiPieceModal() {
                if (this.$root.closeMultiPieceModal) this.$root.closeMultiPieceModal();
            },

            // ---------- نافذة المهمة المشتركة ----------
            closeComposer() {
                if (this.$root.closeComposer) this.$root.closeComposer();
            },
            saveTask() {
                if (this.$root.saveTask) this.$root.saveTask();
            },
            // قائمة العناوين المحفوظة (المنطق في tasks.js على $root)
            onTitleInput() {
                // بعد أن يكتب المستخدم عنوانه، لم يعد العنوان مقترحاً آلياً
                if (this.draft) this.draft.autoGenerated = false;
            },
            toggleTitlePicker() {
                if (this.$root.toggleTitlePicker) this.$root.toggleTitlePicker();
            },
            pickTitle(title) {
                if (this.$root.pickTaskTitle) this.$root.pickTaskTitle(title);
            },
            addCurrentTitle() {
                if (this.$root.addCurrentTaskTitle) this.$root.addCurrentTaskTitle();
            },
            requestDeleteTitle(title) {
                if (this.$root.requestDeleteTaskTitle) this.$root.requestDeleteTaskTitle(title);
            },
            cancelDeleteTitle() {
                if (this.$root.cancelDeleteTaskTitle) this.$root.cancelDeleteTaskTitle();
            },
            confirmDeleteTitle(title) {
                if (this.$root.confirmDeleteTaskTitle) this.$root.confirmDeleteTaskTitle(title);
            },
            toggleParcelPicker() {
                if (this.$root.toggleParcelPicker) this.$root.toggleParcelPicker();
            },
            pickParcel(p) {
                if (this.$root.pickParcel) this.$root.pickParcel(p);
            },
            linkParcelCustom() {
                if (this.$root.linkParcelCustom) this.$root.linkParcelCustom();
            },
            clearParcelLink() {
                if (this.$root.clearParcelLink) this.$root.clearParcelLink();
            },
        },
    };

    // ============ قائمة النقاط الثلاث (موحّدة) ============
    const TopMenuTemplate = `
<div class="relative top-menu-wrapper">
    <button type="button" class="header-action" @click.stop="toggle()" :title="t('nav.menu')">
        <i class="fas fa-ellipsis-v text-sm"></i>
    </button>
    <div v-if="showTopMenu" class="top-menu-dropdown" @click.stop>
        <template v-for="item in menuItems" :key="item.id || 'div-' + item._i">
            <div v-if="item.divider" class="top-menu-divider"></div>
            <button v-else type="button" class="top-menu-item" @click="onSelect(item)">
                <i class="fas" :class="[item.icon, item.color]"></i>
                <span>{{ t(item.labelKey) }}</span>
            </button>
        </template>
        <div class="top-menu-divider"></div>
        <div class="theme-toggle-row">
            <button @click="setTheme('light')" class="theme-toggle-btn" :class="{ 'active-light': themeMode === 'light' }">
                <i class="fas fa-sun"></i>
            </button>
            <button @click="setTheme('dark')" class="theme-toggle-btn" :class="{ 'active-dark': themeMode === 'dark' }">
                <i class="fas fa-moon"></i>
            </button>
            <button @click="setTheme('auto')" class="theme-toggle-btn" :class="{ 'active-auto': themeMode === 'auto' }">
                <i class="fas fa-magic"></i>
            </button>
        </div>
    </div>
</div>
`;

    const SwipexTopMenu = {
        name: "SwipexTopMenu",
        template: TopMenuTemplate,
        data() {
            let i = 0;
            return {
                menuItems: TOP_MENU.map((it) => (it.divider ? Object.assign({ _i: i++ }, it) : it)),
            };
        },
        computed: {
            page() {
                return this.$root.appPage;
            },
            showTopMenu: rootState("showTopMenu"),
            themeMode() {
                return (this.$root.settings || {}).themeMode;
            },
        },
        methods: {
            ...I18N_METHODS,
            toggle() {
                this.showTopMenu = !this.showTopMenu;
            },
            go(url) {
                if (this.$root && typeof this.$root.navigate === "function") {
                    this.$root.navigate(url);
                } else {
                    window.location.href = url;
                }
            },
            onSelect(item) {
                const r = this.$root;
                r.showTopMenu = false;
                if (item.href) {
                    this.go(item.href);
                    return;
                }
                // إجراءات الطرود تعمل في الرئيسية فقط، ومن باقي الصفحات ننتقل إليها
                if (this.page === "home") {
                    const fn = r[item.run];
                    if (typeof fn === "function") fn.call(r);
                } else {
                    this.go("index.html#" + item.id);
                }
            },
            setTheme(mode) {
                if (this.$root.setTheme) this.$root.setTheme(mode);
            },
        },
    };

    // ============ تثبيت المكوّنات ============
    global.SwipexShell = {
        navItems: NAV_ITEMS,
        topMenu: TOP_MENU,
        fabActions: FAB_ACTIONS_HOME,
        page: currentPage,
        install(app) {
            app.component("swipex-header", SwipexHeader);
            app.component("swipex-shell", SwipexShell);
            app.component("swipex-top-menu", SwipexTopMenu);
        },
    };
})(typeof window !== "undefined" ? window : globalThis);
