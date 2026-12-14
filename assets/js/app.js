// ============================================
// assets/js/app.js
// ملف التشغيل الرئيسي - يجمع كل المكونات
// ============================================

// تنظيف الـ state قبل البدء
appState.showAddModal = false;
appState.showImportSummary = false;
appState.showHistoryModal = false;
appState.drawerOpen = false;

const { createApp } = Vue;

// الصفحات التي يمكن التنقل إليها داخل التطبيق (بدون إعادة تحميل)
const ROUTABLE_PAGES = ['index.html', 'tasks.html', 'archive.html', 'settings.html'];
const UPDATE_CONTROL_CACHE = 'swipex-update-control-ready-v1';
const PAGE_HTML_CACHE = new Map();
const PAGE_RENDER_CACHE = new Map();

function prepareRoutablePage(file) {
    if (PAGE_HTML_CACHE.has(file)) return Promise.resolve(PAGE_HTML_CACHE.get(file));
    const request = fetch(file, { credentials: 'same-origin', cache: 'default' })
        .then((response) => {
            if (!response.ok) throw new Error('HTTP ' + response.status);
            return response.text();
        })
        .then((html) => {
            PAGE_HTML_CACHE.set(file, html);
            return html;
        });
    PAGE_HTML_CACHE.set(file, request);
    return request;
}

function compileRoutablePage(file, html) {
    if (PAGE_RENDER_CACHE.has(file)) return PAGE_RENDER_CACHE.get(file);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const host = doc.getElementById('app');
    if (!host) throw new Error('لا يوجد #app في ' + file);
    const pageMarkup = '<div class="swipex-page-root" style="display: contents" :key="pageKey">'
        + host.innerHTML + '</div>';
    const pageRender = Vue.compile(pageMarkup);
    if (typeof pageRender !== 'function') throw new Error('فشل ترجمة قالب ' + file);
    const page = (doc.body && doc.body.dataset && doc.body.dataset.page)
        || file.replace(/\.html$/, '');
    const prepared = { pageRender, page, title: doc.title || '' };
    PAGE_RENDER_CACHE.set(file, prepared);
    return prepared;
}

function preloadRoutablePages(app) {
    const current = app.__currentPageFile || '';
    const schedule = window.requestIdleCallback
        ? (callback) => window.requestIdleCallback(callback, { timeout: 1200 })
        : (callback) => window.setTimeout(callback, 400);
    schedule(() => {
        ROUTABLE_PAGES.forEach((file) => {
            if (file !== current) {
                prepareRoutablePage(file)
                    .then((html) => compileRoutablePage(file, html))
                    .catch(() => {});
            }
        });
    });
}

// ========================================================================
// تحميل كسول للمكتبات الثقيلة (xlsx, Sortable, pdf)
// تُجلب مرة واحدة وتُخزّن في window لإعادة الاستخدام دون إعادة تحميل الصفحة.
// ========================================================================
const HEAVY_LIB_URLS = {
  xlsx:      './assets/libs/xlsx.full.min.js',
  sortable:  './assets/libs/Sortable.min.js',
  pdf:       './assets/libs/pdf.min.js',
};
const heavyLibLoadCache = {};

async function loadHeavyLib(lib) {
  const url = HEAVY_LIB_URLS[lib];
  if (!url) return console.warn(`[lazy] مكتبة غير معروفة: ${lib}`);
  if (heavyLibLoadCache[lib]) return heavyLibLoadCache[lib];
  // إذا كانت المكتبة موجودة بالفعل في النافذة (لأي سبب)، لا نعيد التحميل
  if ((lib === 'xlsx' && window.XLSX) ||
      (lib === 'sortable' && window.Sortable) ||
      (lib === 'pdf' && window.pdfjsLib)) {
    heavyLibLoadCache[lib] = Promise.resolve();
    return heavyLibLoadCache[lib];
  }
  heavyLibLoadCache[lib] = (async () => {
    await new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = url;
      s.defer = true;
      s.onload = resolve;
      s.onerror = () => reject(new Error(`فشل تحميل المكتبة: ${lib}`));
      document.head.appendChild(s);
    });
    console.log(`[lazy] تم تحميل المكتبة: ${lib}`);
  })();
  return heavyLibLoadCache[lib];
}

// تجهيز دالة عامة على النافذة لاستدعاء التحميل الكسول من أي ملف صفحة
window.loadHeavyLib = loadHeavyLib;
let pendingAppUpdateWorker = null;
let appServiceWorkerRegistration = null;

function readWorkerRelease(worker) {
    if (!worker || typeof MessageChannel === 'undefined') return Promise.resolve(null);
    return new Promise((resolve) => {
        const channel = new MessageChannel();
        const timeout = setTimeout(() => {
            channel.port1.close();
            resolve(null);
        }, 2000);
        channel.port1.onmessage = (event) => {
            clearTimeout(timeout);
            channel.port1.close();
            resolve(event.data && event.data.release ? event.data.release : null);
        };
        try {
            worker.postMessage({ type: 'GET_APP_VERSION' }, [channel.port2]);
        } catch (e) {
            clearTimeout(timeout);
            channel.port1.close();
            resolve(null);
        }
    });
}

async function fetchReleaseInfo() {
    try {
        const response = await fetch('./app-version.json', { cache: 'no-store' });
        return response.ok ? await response.json() : null;
    } catch (e) {
        return null;
    }
}

function compareAppVersions(left, right) {
    const parse = (version) => String(version || '').split('.').map((part) => Number.parseInt(part, 10) || 0);
    const a = parse(left);
    const b = parse(right);
    for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
        const difference = (a[index] || 0) - (b[index] || 0);
        if (difference !== 0) return difference;
    }
    return 0;
}

function announceWaitingAppUpdate(app, registration, force = false) {
    const worker = registration && registration.waiting;
    if (!worker) return Promise.resolve(false);
    pendingAppUpdateWorker = worker;
    return (async () => {
        const release = await readWorkerRelease(worker) || await fetchReleaseInfo();
        app.appUpdateInfo = release && typeof release === 'object'
            ? release
            : { version: '', notes: {} };
        app.appUpdateDismissKey = `swipex-update-dismissed-${app.appUpdateInfo.version || 'available'}`;
        if (force || sessionStorage.getItem(app.appUpdateDismissKey) !== '1') {
            app.appUpdateAvailable = true;
        }
        return true;
    })();
}

// يُرجع { waiting, installing } بدل قيمة واحدة، حتى لا نخلط بين
// "لا يوجد عامل خدمة جديد" و"العامل الجديد ما زال يثبّت الملفات".
function waitForAppWorkerInstall(registration) {
    if (registration.waiting) return Promise.resolve({ waiting: registration.waiting, installing: false });
    const worker = registration.installing;
    if (!worker) return Promise.resolve({ waiting: null, installing: false });
    if (worker.state === 'installed') {
        return Promise.resolve({ waiting: registration.waiting || worker, installing: false });
    }

    return new Promise((resolve) => {
        const finish = () => {
            worker.removeEventListener('statechange', onStateChange);
            clearTimeout(timeout);
            const settled = registration.waiting || (worker.state === 'installed' ? worker : null);
            resolve({ waiting: settled, installing: !settled });
        };
        const onStateChange = () => {
            if (worker.state === 'installed' || worker.state === 'redundant') finish();
        };
        // التثبيت يخزّن كل ملفات التطبيق + سكربتات Firebase، وقد يتجاوز 20 ثانية
        // على اتصال بطيء؛ نُبقي supervising بدل التصريح بأن الملفات لن تجهز أبداً.
        const timeout = setTimeout(finish, 45000);
        worker.addEventListener('statechange', onStateChange);
    });
}

function initializeAppUpdates(app) {
    if (app._appUpdateFlowInitialized || !('serviceWorker' in navigator)) return;
    app._appUpdateFlowInitialized = true;

    // This marker tells the next worker release that the consent UI is installed.
    if ('caches' in window) {
        caches.open(UPDATE_CONTROL_CACHE).then((cache) =>
            cache.put(new URL('./ready', window.location.href), new Response('ready'))
        ).catch((e) => console.warn('تعذر تهيئة تحديثات التطبيق:', e));
    }

    navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!app.appUpdateApplying) return;
        const version = app.appUpdateInfo && app.appUpdateInfo.version;
        if (version) localStorage.setItem('swipex_app_version', version);
        window.location.reload();
    });

    navigator.serviceWorker.ready.then((registration) => {
        appServiceWorkerRegistration = registration;
        readWorkerRelease(registration.active).then((release) => {
            if (!release || !release.version) return;
            app.appVersion = release.version;
            localStorage.setItem('swipex_app_version', release.version);
        });
        registration.addEventListener('updatefound', () => {
            const installing = registration.installing;
            if (!installing) return;
            installing.addEventListener('statechange', () => {
                if (installing.state === 'installed' && navigator.serviceWorker.controller) {
                    announceWaitingAppUpdate(app, registration);
                }
            });
        });

        announceWaitingAppUpdate(app, registration);

        const lastCheck = Number(localStorage.getItem('swipex_update_last_check') || 0);
        if (navigator.onLine && Date.now() - lastCheck > 6 * 60 * 60 * 1000) {
            registration.update().then(() => {
                localStorage.setItem('swipex_update_last_check', String(Date.now()));
                announceWaitingAppUpdate(app, registration);
            }).catch((e) => console.warn('تعذر التحقق من تحديث التطبيق:', e));
        }

        window.addEventListener('online', () => {
            registration.update().then(() => announceWaitingAppUpdate(app, registration))
                .catch((e) => console.warn('تعذر التحقق من تحديث التطبيق:', e));
        });
    }).catch((e) => console.warn('تعذر بدء فحص تحديث التطبيق:', e));
}

const appOptions = {
    data() {
        return appState;
    },
    
    computed: {
        // i18n: هل اتجاه الواجهة الحالي RTL؟ (يحترم إعداد الاتجاه اليدوي، والتلقائي يتبع اللغة)
        isRtl() {
            if (typeof this.resolvedDirection === 'function') return this.resolvedDirection() === 'rtl';
            const lang = (this.settings && this.settings.language) || window.i18nDefaultLang || "ar";
            const registry = window.i18nRegistry || {};
            const entry = registry[lang] || registry[window.i18nDefaultLang || "ar"];
            const pack = entry ? (typeof entry === "function" ? entry() : entry) : null;
            return ((pack && pack.meta && pack.meta.dir) || "rtl") === "rtl";
        },
        settingsBackupAvailable() {
            const revision = this._settingsBackupRevision;
            try {
                const backups = JSON.parse(localStorage.getItem("swipex_settings_backups") || "[]");
                return Number.isFinite(revision) && Array.isArray(backups) && backups.length > 0;
            } catch (e) {
                return false;
            }
        },
        // i18n: خريطة مفاتيح محرر SMS → عناوين القواميس (العربية/الفرنسية/الإنجليزية)
        smsEditorTitleKeys() {
            return {
                smsTemplate: "sms_editor.title_delivery",
                whatsappTemplate: "sms_editor.title_whatsapp",
                smsStatusTemplate: "sms_editor.title_no_answer",
                smsWrongNumberTemplate: "sms_editor.title_wrong_number",
            };
        },
        uniqueMunicipalities() {
            return (typeof window.appMethods !== 'undefined' && window.appMethods.uniqueMunicipalities) ? window.appMethods.uniqueMunicipalities.call(this) : [];
        },
        hasActiveFilters() {
            return (typeof window.appMethods !== 'undefined' && window.appMethods.hasActiveFilters) ? window.appMethods.hasActiveFilters.call(this) : false;
        },
        visibleStatusFilters() {
            return (typeof window.appMethods !== 'undefined' && window.appMethods.visibleStatusFilters) ? window.appMethods.visibleStatusFilters.call(this) : [];
        },
        filteredParcels() {
            return (typeof window.appMethods !== 'undefined' && window.appMethods.filteredParcels) ? window.appMethods.filteredParcels.call(this) : [];
        },
        reminderSchedule() {
            return this.buildReminderSchedule();
        },
        totalCash() {
            return (typeof window.appMethods !== 'undefined' && window.appMethods.totalCash) ? window.appMethods.totalCash.call(this) : 0;
        },
        remainingCount() {
            return (typeof window.appMethods !== 'undefined' && window.appMethods.remainingCount) ? window.appMethods.remainingCount.call(this) : 0;
        },
        getStatsForSettings() {
            return (typeof window.appMethods !== 'undefined' && window.appMethods.getStatsForSettings) ? window.appMethods.getStatsForSettings.call(this) : {};
        },
        settingsStats() {
            return (typeof window.appMethods !== 'undefined' && window.appMethods.getStatsForSettings) ? window.appMethods.getStatsForSettings.call(this) : {};
        },
        editMunicipalitySuggestions() {
            return (typeof window.appMethods !== 'undefined' && window.appMethods.editMunicipalitySuggestions) ? window.appMethods.editMunicipalitySuggestions.call(this) : [];
        },
        archiveList() {
            return Object.entries(this.archive || {}).map(([tracking, data]) => {
                const events = Array.isArray(data)
                    ? data
                    : (data && Array.isArray(data.events) ? data.events : (data ? [data] : []));
                let latest = data && !Array.isArray(data) ? data.latest : null;
                if (!latest) {
                    latest = events.reduce((current, event) => {
                        if (!current) return event;
                        return new Date(event && event.lastUpdate || 0) > new Date(current.lastUpdate || 0)
                            ? event
                            : current;
                    }, null);
                }
                if (!latest && events.length === 0) return null;
                return { tracking, events, ...(latest || {}) };
            }).filter(Boolean)
                .sort((a, b) => new Date(b.lastUpdate || 0) - new Date(a.lastUpdate || 0));
        },
        archiveFilterContext() {
            let list = this.archiveList;
            const q = String(this.archiveSearch || '').trim().toLowerCase();
            if (q) {
                return list.filter(item => {
                    const subTrackings = Array.isArray(item.subTrackings) ? item.subTrackings : [];
                    const subText = subTrackings.map(s => (s.tracking || '') + ' ' + (s.pin || '')).join(' ').toLowerCase();
                    return (item.tracking || '').toLowerCase().includes(q) ||
                        (item.receiver || '').toLowerCase().includes(q) ||
                        (item.phone || '').includes(q) ||
                        (item.phone2 || '').includes(q) ||
                        (item.notes || '').toLowerCase().includes(q) ||
                        (item.tag || '').toLowerCase().includes(q) ||
                        (item.municipality || '').toLowerCase().includes(q) ||
                        subText.includes(q) ||
                        ((typeof window.appMethods !== 'undefined' && window.appMethods.getLocationSearchText) ? window.appMethods.getLocationSearchText.call(this, item) : '').includes(q);
                });
            }
            if (this.archiveMunicipalityFilter) {
                list = list.filter(item => item.municipality === this.archiveMunicipalityFilter);
            }
            if (this.archiveTagFilter) {
                list = list.filter(item => item.tag === this.archiveTagFilter);
            }
            return list;
        },
        filteredArchive() {
            let list = this.archiveFilterContext;
            if (!String(this.archiveSearch || '').trim() && this.archiveStatusFilter) {
                list = list.filter(item => item.status === this.archiveStatusFilter);
            }
            return list;
        },
        archiveMunicipalityOptions() {
            const set = new Set();
            this.archiveList.forEach((item) => {
                if (item.municipality) set.add(item.municipality);
            });
            return Array.from(set).sort((a, b) => a.localeCompare(b, "ar"));
        },
        archiveTagOptions() {
            const set = new Set();
            this.archiveList.forEach((item) => {
                if ((!this.archiveMunicipalityFilter || item.municipality === this.archiveMunicipalityFilter) && item.tag) {
                    set.add(item.tag);
                }
            });
            return Array.from(set).sort((a, b) => a.localeCompare(b, "ar"));
        },
        archiveStatusOptions() {
            const counts = new Map();
            this.archiveFilterContext.forEach((item) => {
                counts.set(item.status, (counts.get(item.status) || 0) + 1);
            });
            return this.allStatuses
                .map((status) => ({ ...status, count: counts.get(status.name) || 0 }))
                .filter((status) => status.count > 0);
        },
        _archivePhoneMap() {
            return this._buildArchivePhoneMap();
        },
        unreadNotificationsCount() {
            return this.notifications.filter(n => !n.read).length;
        },
        favInfoData() {
            if (!this.favInfoParcelId) return null;
            const parcel = this.parcels.find(p => p.id === this.favInfoParcelId);
                if (!parcel) return null;
            return (typeof window.appMethods !== 'undefined' && window.appMethods.getFavoriteInfo) ? window.appMethods.getFavoriteInfo.call(this, parcel) : null;
        },
        allStatuses() {
            const custom = (this.settings.customStatuses || []).map(s => ({
                name: s.name,
                color: s.color,
                dot: s.dot,
                icon: s.icon,
                hex: s.hex,
                isCustom: true
            }));
            const all = [...this.statusList, ...custom];
            const order = this.settings.statusOrder || [];
            if (order.length > 0) {
                const ordered = [];
                order.forEach(name => {
                    const found = all.find(s => s.name === name);
                    if (found) ordered.push(found);
                });
                all.forEach(s => {
                    if (!order.includes(s.name)) ordered.push(s);
                });
                return ordered;
            }
            return all;
        },
        // تجميعات الحالات: تنظيم الحالات في مجموعات (تُظهر في نافذة تغيير الحالة والإحصائيات)
        groupedStatuses() {
            const configuredGroups = this.settings.statusGroups || [];
            const all = this.allStatuses;
            if (configuredGroups.length === 0) {
                return [{ group: { id: 'all', name: '', icon: '', color: '', layout: 'column' }, statuses: all }];
            }
            const assigned = new Set();
            configuredGroups.forEach(g => (g.statuses || []).forEach(s => assigned.add(s)));
            const result = configuredGroups.map((g, gi) => {
                const statuses = (g.statuses || [])
                    .map(name => all.find(s => s.name === name))
                    .filter(Boolean);
                return {
                    group: {
                        id: g.id || ('sg' + gi),
                        name: g.name || this.t('settings.status_group_unnamed'),
                        icon: g.icon || 'fa-layer-group',
                        color: g.color || '#6b7280',
                        layout: g.layout === 'row' ? 'row' : 'column',
                    },
                    statuses,
                };
            });
            const unassigned = all.filter(s => !assigned.has(s.name));
            if (unassigned.length > 0) {
                result.push({
                    group: { id: 'unassigned', name: this.t('settings.status_group_unassigned'), icon: 'fa-folder-open', color: '#9ca3af', layout: 'column' },
                    statuses: unassigned,
                });
            }
            return result;
        },
        // إحصائيات مجمّعة: إظهار الحالات التي لديها طرود فعلية
        dashboardGroups() {
            return this.groupedStatuses
                .map(g => ({
                    ...g,
                    statuses: g.statuses.filter(s => (this.getDashboardStats()[s.name] || 0) > 0),
                }))
                .filter(g => g.statuses.length > 0);
        }
    },
    
    watch: {
        'filters.search'() {
            this.saveFilters();
        },
        'filters.municipality'() {
            this.saveFilters();
        },
        'filters.status'() {
            this.saveFilters();
        },
        'filters.tag'() {
            this.saveFilters();
        },
        'showTagsDropdown'() {
            this.$nextTick(() => {
                if (this.showTagsDropdown) {
                    this.initTagSortable();
                }
            });
        },
        // إعادة تهيئة Sortable عند تغيير البيانات المفلترة
        filteredParcels() {
            this.$nextTick(() => {
                this.initSortable();
            });
        },
        reminderSchedule: {
            handler() {
                this.scheduleReminderSync();
            },
            immediate: true,
        },
        // i18n: عند تغيّر اللغة (محلياً أو عبر المزامنة السحابية) يُعاد تطبيق الاتجاه
        'settings.language'() {
            this.applyLanguageDirection();
        },
        // i18n/dir: عند تغيّر اتجاه التطبيق (يمين/يسار/تلقائي) يُعاد تطبيقه فوراً
        'settings.direction'() {
            this.applyLanguageDirection();
        },
        archiveMunicipalityFilter() {
            if (this.archiveTagFilter && !this.archiveTagOptions.includes(this.archiveTagFilter)) {
                this.archiveTagFilter = '';
            }
            if (this.archiveStatusFilter && !this.archiveStatusOptions.some((status) => status.name === this.archiveStatusFilter)) {
                this.archiveStatusFilter = '';
            }
            this.archiveVisibleCount = 30;
        },
        archiveTagFilter() {
            if (this.archiveStatusFilter && !this.archiveStatusOptions.some((status) => status.name === this.archiveStatusFilter)) {
                this.archiveStatusFilter = '';
            }
            this.archiveVisibleCount = 30;
        }
    },
    
    mounted() {
        // Merge global method packs (if any) into the instance so calls like loadCurrentUser work
        const mergeGlobalMethods = (name) => {
            try {
                const src = (typeof window !== 'undefined' && window[name]) ? window[name] : null;
                if (src && typeof src === 'object') {
                    Object.keys(src).forEach(k => {
                        if (typeof src[k] === 'function') {
                            this[k] = src[k].bind(this);
                        } else {
                            this[k] = src[k];
                        }
                    });
                }
            } catch (e) {
                console.warn('Failed merging methods:', name, e);
            }
        };
        mergeGlobalMethods('appMethods');
        mergeGlobalMethods('pdfFunctions');
        mergeGlobalMethods('importExcelFunctions');
        mergeGlobalMethods('scannerFunctions');
        initializeAppUpdates(this);

        this._parcelLoadingTimer = setTimeout(() => {
            this._parcelLoadingTimer = null;
            if (!this._parcelLoadingResolved) this.isLoadingParcels = true;
        }, 120);

        // تحميل المستخدم أولاً (متزامن)
        console.log('🚀 بدء التطبيق...');
        if (typeof this.loadCurrentUser === 'function') {
            this.loadCurrentUser();
        }
        
        // تحميل الفلاتر والثيم فوراً
        this.loadFilters();
        this.applyTheme();

        // i18n: تطبيق لغة الواجهة واتجاهها (lang/dir) على مستوى الصفحة
        this.applyLanguageDirection();
        
        // الاستماع لتغييرات الثيم
        window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
            if (this.settings.themeMode === 'auto') this.applyTheme();
        });

        // إصلاح: تصفير حالة الضغط المستمر على زر واتساب إن عاد التطبيق للواجهة
        // بعد أن قاطع نظام التشغيل تسلسل اللمس (بسبب التحويل لتطبيق واتساب)
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden) {
                if (typeof this.clearWhatsappLongPressTimer === 'function') {
                    this.clearWhatsappLongPressTimer();
                }
                this.whatsappLongPressTriggered = false;
            }
        });
        
        // انتظار تأكيد المصادقة قبل تحميل البيانات
        const startLoad = () => {
            console.log('⏳ جاري تحميل البيانات...');
            // loadData أصبح محلياً أولاً: يعرض البيانات فوراً ويجدول المزامنة
            // السحابية في الخلفية (لا ينتظرها - syncStatus يُضبط من داخل المزامنة).
            this.loadData().then(() => {
                console.log('✓ اكتمل تحميل البيانات المحلية');
                // محطات الاحتفال تُطلق مرة واحدة يومياً: تُقرأ أعلامها بعد ضبط sessionDate
                if (typeof this._loadCelebrationSeen === 'function') this._loadCelebrationSeen();
            }).catch((e) => {
                console.error('❌ فشل تحميل البيانات:', e);
                this.syncStatus = 'error';
            });
        };
        
        if (typeof firebase !== 'undefined' && firebase.auth().currentUser) {
            startLoad();
        } else if (typeof firebase !== 'undefined') {
            let loaded = false;
            const unsubAuth = firebase.auth().onAuthStateChanged(user => {
                if (loaded) return;
                loaded = true;
                unsubAuth();
                startLoad();
            });
            // حماية: إذا لم يستجب خلال 3 ثوانٍ، حمّل البيانات المحلية
            setTimeout(() => {
                if (!loaded) {
                    loaded = true;
                    console.log('⚠ تجاوز مهلة المصادقة - تحميل محلي');
                    startLoad();
                }
            }, 3000);
        } else {
            console.log('⚠ Firebase غير متاح - تحميل محلي فقط');
            startLoad();
        }
        
        setTimeout(() => this.initSortable(), 500);
        this.detectDuplicates();
        this.initNotifications();

        // إجراءات قادمة من صفحات أخرى عبر hash (من قائمة ⋮ الموحّدة / زر +)
        this.runHashAction();

        // ============ التنقل الداخلي ============
        // الصفحة الحالية + اعتراض روابط الصفحات الداخلية + زر الرجوع في المتصفح
        this.__currentPageFile = (window.location.pathname.split('/').pop() || 'index.html');
        const initialArchiveSearch = new URLSearchParams(window.location.search);
        if (this.__currentPageFile === 'archive.html' && initialArchiveSearch.has('search')) {
            this.archiveSearch = initialArchiveSearch.get('search') || '';
        }

        document.addEventListener('click', (e) => {
            const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
            if (!a) return;
            const href = a.getAttribute('href');
            if (!href || a.target === '_blank' || a.hasAttribute('download')) return;
            if (/^(https?:|mailto:|tel:|javascript:|data:|#)/i.test(href)) return;
            const file = href.split('#')[0].split('?')[0].split('/').pop();
            if (ROUTABLE_PAGES.indexOf(file) === -1) return;
            e.preventDefault();
            this.navigate(href);
        });

        window.addEventListener('popstate', () => {
            const file = (window.location.pathname.split('/').pop() || 'index.html');
            if (file === this.__currentPageFile) return;
            this.navigate(window.location.pathname.split('/').pop() + window.location.hash, { push: false });
        });

        preloadRoutablePages(this);

        const resetScannerOnLoad = () => {
            this.$nextTick(() => {
                this.showScanner = false;
            });
        };
        if (document.readyState === 'complete') {
            resetScannerOnLoad();
        } else {
            window.addEventListener('load', resetScannerOnLoad, { once: true });
        }
        
        // Close filter/search popups whenever the user touches or scrolls outside them.
        const closeFilterPopups = (event) => {
            const target = event && event.target;
            if (!target) return;

            const insideSearch = target.closest('.search-wrapper') || target.closest('.top-search-toggle');
            const insideMunicipality = target.closest('.municipality-dropdown') || target.closest('.municipality-filter-toggle');
            const insideTags = target.closest('.tags-dropdown') || target.closest('.tags-filter-toggle');
            const insideTopMenu = target.closest('.top-menu-wrapper');

            if (this.showFilters && !insideSearch) {
                this.showFilters = false;
            }
            if (this.showMunicipalityDropdown && !insideMunicipality) {
                this.showMunicipalityDropdown = false;
            }
            if (this.showTagsDropdown && !insideTags) {
                this.showTagsDropdown = false;
            }
            if (this.showTopMenu && !insideTopMenu) {
                this.showTopMenu = false;
            }
        };

        document.addEventListener('pointerdown', closeFilterPopups, true);
        document.addEventListener('touchstart', closeFilterPopups, true);

        // Scroll listener for header hide/show
        window.addEventListener('scroll', () => this.handleScroll(), { passive: true });
        
        // Pull-to-search: يعمل فقط بالسحب بأصبعين، وليس بإصبع واحد
        let pullStartY = 0;
        let pullStartTouchCount = 0;

        document.addEventListener('touchstart', (e) => {
            if (window.scrollY === 0 && this.appPage === 'home' && !this.showFilters) {
                if (e.touches.length === 2) {
                    const touchYs = Array.from(e.touches).map(t => t.clientY);
                    pullStartY = Math.min(...touchYs);
                    pullStartTouchCount = 2;
                } else {
                    pullStartY = 0;
                    pullStartTouchCount = 0;
                }
            } else {
                pullStartY = 0;
                pullStartTouchCount = 0;
            }
        }, { passive: true });

        document.addEventListener('touchend', (e) => {
            if (pullStartTouchCount === 2 && pullStartY > 0) {
                const endTouchY = e.changedTouches.length > 0
                    ? Array.from(e.changedTouches).reduce((sum, touch) => sum + touch.clientY, 0) / e.changedTouches.length
                    : pullStartY;
                const pullDistance = endTouchY - pullStartY;

                if (pullDistance > 80) {
                    this.showFilters = true;
                    this.$nextTick(() => {
                        if (this.$refs.searchInput) this.$refs.searchInput.focus();
                    });
                }
                pullStartY = 0;
                pullStartTouchCount = 0;
            }
        }, { passive: true });
        
        // استقبال رسائل من Service Worker
        if ('serviceWorker' in navigator) {
            navigator.serviceWorker.addEventListener('message', (event) => {
                if (event.data && event.data.type === 'NOTIFICATION_CLICK') {
                    if (event.data.tracking) {
                        this.filters.search = event.data.tracking;
                        this.filters.municipality = '';
                        this.filters.status = '';
                    }
                }
            });
        }
        
        // ملاحظة: initFirestoreListener يتم استدعاؤه في loadCurrentUser بعد تأكيد المصادقة
        
        // تحديث حالة الإنترنت
        this.checkInternetConnection();
        window.addEventListener('online', () => this.checkInternetConnection());
        window.addEventListener('offline', () => this.updateOnlineStatus(false));
        setInterval(() => this.checkInternetConnection(), 10000);
        
        // حفظ محلي فقط عند إغلاق/تجديد الصفحة (beforeunload)
        // الكتابة غير المتزامنة (Firestore) لا تعمل في beforeunload
        // flushDeferredSave: يُنفِّذ أي حفظ مؤجّل معلّق (إعادة ترتيب بالسحب)
        // فوراً حتى لا يضيع الترتيب عند التنقل السريع بين الصفحات — وعندئذٍ
        // يكتب البيانات المحلية بنفسه فلا داعي لكتابة مزدوجة معه.
        window.addEventListener('beforeunload', () => {
            if (this._deferredSavePending) {
                this.flushDeferredSave();
            } else {
                this.syncLocalStorage();
            }
        });
    },
    
    methods: {
        ...(typeof window.appMethods !== 'undefined' ? window.appMethods : {}),
        ...(typeof window.pdfFunctions !== 'undefined' ? window.pdfFunctions : {}),
        ...(typeof window.importExcelFunctions !== 'undefined' ? window.importExcelFunctions : {}),
        ...(typeof window.scannerFunctions !== 'undefined' ? window.scannerFunctions : {}),

        dismissAppUpdate() {
            if (this.appUpdateDismissKey) sessionStorage.setItem(this.appUpdateDismissKey, '1');
            this.appUpdateAvailable = false;
        },

        async checkForAppUpdates() {
            if (this.appUpdateChecking) return;
            if (!navigator.onLine) {
                this.showToast(this.t('msg.app_update_offline'), 'info');
                return;
            }

            this.appUpdateChecking = true;
            try {
                const registration = appServiceWorkerRegistration || await navigator.serviceWorker.ready;
                appServiceWorkerRegistration = registration;
                await registration.update();
                const install = await waitForAppWorkerInstall(registration);

                if (install.waiting) {
                    await announceWaitingAppUpdate(this, registration, true);
                    this.showToast(this.t('msg.app_update_available', {
                        version: this.appUpdateInfo && this.appUpdateInfo.version
                            ? `v${this.appUpdateInfo.version}`
                            : '',
                    }), 'success');
                    return;
                }

                // عامل خدمة جديد ثُبِّت فعلاً ولم يستقر في waiting: دعنا نلتقط
                // controllerchange بدل أن نُبلغ عن "الملفات لم تجهز" وهي في الحقيقة جارية.
                if (install.installing) {
                    this.showToast(this.t('msg.app_update_preparing'), 'info', 5000);
                    return;
                }

                // لا يوجد عامل خدمة منتظر: إمّا أن service-worker.js على الخادم مطابق للمثبَّت،
                // أو لا نعرف النسخة النشطة. نقارن فقط عندما تكون معروفة، وإلا فلا
                // نَزعم وجود إصدار أحدث لم نتمكّن من إثباته.
                const activeRelease = await readWorkerRelease(registration.active);
                const activeVersion = (activeRelease && activeRelease.version)
                    || localStorage.getItem('swipex_app_version')
                    || '';
                const latestVersion = (await fetchReleaseInfo() || {}).version;

                if (activeVersion && latestVersion && compareAppVersions(latestVersion, activeVersion) > 0) {
                    this.showToast(this.t('msg.app_update_not_ready'), 'warning');
                    return;
                }
                this.showToast(this.t('msg.app_up_to_date', {
                    version: activeVersion ? `v${activeVersion}` : '',
                }), 'info');
            } catch (e) {
                console.error('checkForAppUpdates:', e);
                this.showToast(this.t('msg.app_update_failed'), 'error');
            } finally {
                this.appUpdateChecking = false;
            }
        },

        applyAppUpdate() {
            const worker = pendingAppUpdateWorker || appServiceWorkerRegistration?.waiting;
            if (!worker) {
                this.appUpdateAvailable = false;
                return;
            }
            this.appUpdateApplying = true;
            worker.postMessage({ type: 'SKIP_WAITING' });
        },
        
        // تحديث حالة الإنترنت
        async checkInternetConnection() {
            if (!navigator.onLine) {
                this.updateOnlineStatus(false);
                return;
            }
            if (this._connectivityCheckPromise) return this._connectivityCheckPromise;

            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 5000);
            this._connectivityCheckPromise = fetch('./manifest.json?__connectivity_check=1', {
                cache: 'no-store',
                signal: controller.signal,
            })
                .then((response) => this.updateOnlineStatus(response.ok && navigator.onLine))
                .catch(() => this.updateOnlineStatus(false))
                .finally(() => {
                    clearTimeout(timeout);
                    this._connectivityCheckPromise = null;
                });

            return this._connectivityCheckPromise;
        },

        updateOnlineStatus(isOnline = navigator.onLine) {
            const previousStatus = this._lastOnlineStatus;
            this._lastOnlineStatus = isOnline;
            this.isOnline = isOnline;
            console.log('🌐 حالة الإنترنت:', isOnline ? '✓ متصل' : '❌ غير متصل');

            if (previousStatus === isOnline) return;
            
            // تحديث Firestore listener إذا كان متصلاً
            if (isOnline) {
                if (!this.firestoreUnsub) {
                    console.log('🔄 تفعيل المستمع الفوري...');
                    this.initFirestoreListener();
                }
                
                // تفعيل مستمعات V2 مبكراً عند توفر الاتصال (إن لم تكن مفعّلة)
                if (typeof this.initV2Listeners === 'function') {
                    this.initV2Listeners();
                }
                
                // مزامنة فورية عند استعادة الاتصال (فقط بعد اكتمال التحميل الأولي)
                if (firestoreSync._initialLoadDone) {
                    setTimeout(() => {
                        console.log('🔄 إعادة مزامنة عند استعادة الاتصال...');
                        this.syncNow();
                    }, 1000);
                }
            } else {
                this.syncStatus = 'offline';
                console.log('⚠ وضع عدم الاتصال - البيانات من الذاكرة المحلية فقط');
            }
        },
        
        // مستمع التغييرات الفوري في Firestore
        initFirestoreListener() {
            try {
                const uid = firebase.auth().currentUser?.uid;
                if (!uid || !window.db) {
                    console.log('⚠ Firestore listener: لا يوجد uid أو db');
                    return;
                }
                
                // إلغاء المستمع السابق إذا كان موجوداً
                if (this.firestoreUnsub) {
                    this.firestoreUnsub();
                    console.log('⚠ تم إلغاء Firestore listener السابق');
                }
                
                const dataRef = window.db.collection('users').doc(uid).collection('data');
                const handleListenerError = (error) => {
                    console.error('❌ خطأ في Firestore listener:', error.message);
                    console.log('🔄 محاولة إعادة تفعيل المستمع...');

                    this._firestoreRetries = (this._firestoreRetries || 0) + 1;
                    const retryDelay = Math.min(this._firestoreRetries * 2000, 30000);
                    console.log(`محاولة رقم ${this._firestoreRetries} (بعد ${retryDelay}ms)`);

                    setTimeout(() => {
                        if (navigator.onLine && this._firestoreRetries < 10) {
                            this.initFirestoreListener();
                        }
                    }, retryDelay);
                };
                const shouldIgnoreSnapshot = (snapshot) => {
                    this._firestoreRetries = 0;
                    if (!firestoreSync._initialLoadDone && snapshot.metadata.fromCache) {
                        console.log('⏳ تجاهل بيانات الكاش - في انتظار التحميل الأولي');
                        return true;
                    }
                    return false;
                };
                const persistRemoteUpdate = () => {
                    this.saveFilters();
                    this.debouncedSyncLocalStorage();
                    console.log('✓ تمت مزامنة البيانات من Firestore');
                };

                const settingsUnsub = dataRef.doc('settings').onSnapshot(
                    (snapshot) => {
                        if (!snapshot.exists || shouldIgnoreSnapshot(snapshot)) return;
                        try {
                            const data = snapshot.data();
                            const rawSettings = firestoreSync.parseSettingsDocument(data);

                            const { _sessionDate, ...remoteSettings } = rawSettings;
                            if (JSON.stringify(remoteSettings) !== JSON.stringify(this.settings)) {
                                console.log('🔄 تحديث الإعدادات من Firestore');
                                this.settings = { ...this.settings, ...remoteSettings };
                                this.applyTheme();
                                this.applyLanguageDirection();
                                persistRemoteUpdate();
                            }
                        } catch (error) {
                            console.error('❌ تعذر تطبيق إعدادات Firestore:', error);
                        }
                    },
                    handleListenerError
                );
                const tasksUnsub = dataRef.doc('tasks').onSnapshot(
                    (snapshot) => {
                        if (!snapshot.exists || shouldIgnoreSnapshot(snapshot)) return;
                        try {
                            const data = snapshot.data();
                            const rawTasks = data.data ? JSON.parse(data.data) : [];
                            const remoteTasks = (window.taskStore ? window.taskStore.normalizeList(rawTasks) : rawTasks);
                            if (JSON.stringify(remoteTasks) !== JSON.stringify(this.tasks)) {
                                console.log('🔄 تحديث المهام من Firestore:', remoteTasks.length, 'مهمة');
                                this.tasks = remoteTasks;
                                persistRemoteUpdate();
                            }
                        } catch (error) {
                            console.error('❌ تعذر تطبيق مهام Firestore:', error);
                        }
                    },
                    handleListenerError
                );
                this.firestoreUnsub = () => {
                    settingsUnsub();
                    tasksUnsub();
                };
                
                console.log('✓ تم تفعيل مستمعي Firestore المباشرين للإعدادات والمهام');
            } catch (e) {
                console.error('❌ فشل تفعيل Firestore listener:', e);
            }
        },

        // ============================================
        // التنقل داخل التطبيق بدون إعادة تحميل الصفحة
        // ============================================
        // نُبدّل دالة render للجذر نفسه (وليس لمكوّن ابن) حتى تبقى
        // حالة التطبيق واحدة: لا إعادة تحميل، لا إعادة اشتراك في Firestore،
        // كل مراجع القالب و $refs تبقى على الجذر.
        navigate(url, options) {
            const opts = options || {};
            const target = String(url || 'index.html');
            const [rawPath, hash] = target.split('#');
            const file = (rawPath || 'index.html').split('?')[0].split('/').pop();

            if (ROUTABLE_PAGES.indexOf(file) === -1) {
                window.location.href = target;
                return Promise.resolve(false);
            }

            const targetParams = new URLSearchParams((rawPath || '').split('?')[1] || '');
            if (file === 'archive.html' && targetParams.has('search')) {
                this.archiveSearch = targetParams.get('search') || '';
            }

            const onCurrentPage = (file === this.__currentPageFile);
            if (onCurrentPage && !hash) {
                this.closePageOverlays();
                return Promise.resolve(false);
            }
            if (this.__navBusy) return Promise.resolve(false);
            this.__navBusy = true;

            return prepareRoutablePage(file)
                .then((html) => {
                    const prepared = compileRoutablePage(file, html);
                    const { pageRender, page, title } = prepared;

                    this.closePageOverlays();
                    this.__currentPageFile = file;
                    document.body.dataset.page = page;
                    this.appPage = page;
                    this.pageKey = page;
                    if (title) document.title = title;

                    if (opts.push !== false && window.history && window.history.pushState) {
                        window.history.pushState({ swipexPage: page }, '', target);
                    }

                    // تبديل قالب الجذر ثم إجباره على إعادة الرسم
                    // (تصفير كاش العرض ضروري لأن كل قالب يحجز خانات خاصة به)
                    this.$.render = pageRender;
                    this.$.renderCache = [];
                    window.scrollTo(0, 0);
                    this.$.update();

                    if (hash) {
                        window.location.hash = hash;
                        this.$nextTick(() => this.runHashAction());
                    }
                    return true;
                })
                .catch((e) => {
                    console.warn('تعذّر التنقل السريع، سيتم التحميل الكامل:', e);
                    window.location.href = target;
                    return false;
                })
                .finally(() => { this.__navBusy = false; });
        },

        // إغلاق كل القوائم/اللوحات المفتوحة قبل تبديل الصفحة
        closePageOverlays() {
            if (this.selectionMode) this.exitParcelSelection();
            const flags = [
                'showTopMenu', 'showYalidineMenu', 'showFabMenu',
                'showNotificationsPanel', 'showNotificationHistory', 'showArchiveExportDialog',
                'drawerOpen', 'showFilters', 'headerHidden', 'showTagsDropdown',
            ];
            flags.forEach((k) => { this[k] = false; });
        },

        // تنفيذ إجراء قادم من صفحة أخرى عبر hash (مثال: index.html#export)
        runHashAction() {
            const hash = String(window.location.hash || '').replace('#', '').toLowerCase();
            if (!hash) return;
            const actions = {
                'pdf': () => this.triggerPdfInput && this.triggerPdfInput(),
                'excel': () => this.triggerFileInput && this.triggerFileInput(),
                'export': () => this.exportExcel && this.exportExcel(),
                'guide': () => this.openGuide && this.openGuide(),
                'dashboard': () => this.openDashboard && this.openDashboard(),
                'add-parcel': () => { this.showAddModal = true; },
                'focus': () => this.enterFocusMode && this.enterFocusMode(),
                'bulk-sms': () => this.openBulkSmsModal && this.openBulkSmsModal(),
            };
            const fn = actions[hash];
            if (fn) {
                this.$nextTick(() => {
                    try { fn(); } catch (e) { console.error('فشل تنفيذ إجراء الصفحة:', hash, e); }
                });
            }
            if (window.history && window.history.replaceState) {
                window.history.replaceState(null, '', window.location.pathname + window.location.search);
            }
        }
    }
};

// ============================================
// دمج ميزات الصفحات (مثل نظام المهام) في خيارات التطبيق
// يتم الدمج في نفس نسخة appState للحفاظ على المراجع المشتركة
// ============================================
// appMethods (methods.js)must be available during the FIRST render, not only in mounted():
// t() / statusLabel() are called from templates, and child components (shell) render
// before the root's mounted() hook runs.
if (window.appMethods && typeof window.appMethods === 'object') {
    appOptions.methods = Object.assign({}, appOptions.methods, window.appMethods);
}

const FEATURE_PACKS = ['tasksFeature'];
FEATURE_PACKS.forEach((packName) => {
    const pack = window[packName];
    if (!pack || typeof pack !== 'object') return;

    if (typeof pack.data === 'function') {
        const baseData = appOptions.data;
        appOptions.data = function () {
            const base = (typeof baseData === 'function' ? baseData.call(this) : baseData) || {};
            return Object.assign(base, pack.data.call(this));
        };
    }
    ['computed', 'watch', 'methods'].forEach((key) => {
        if (pack[key]) appOptions[key] = Object.assign({}, appOptions[key], pack[key]);
    });
    ['mounted', 'beforeUnmount', 'unmounted'].forEach((hook) => {
        if (typeof pack[hook] !== 'function') return;
        const baseHook = appOptions[hook];
        appOptions[hook] = function () {
            if (typeof baseHook === 'function') baseHook.call(this);
            pack[hook].call(this);
        };
    });
});

const swipexApp = createApp(appOptions);

// App Shell المشترك (الهيدر + الشريط السفلي + زر + العائم + المودالات المشتركة)
if (window.SwipexShell && typeof window.SwipexShell.install === 'function') {
    window.SwipexShell.install(swipexApp);
}

// نلفّ محتوى #app بجذر يحمل :key حتى يتم فكّ الشجرة بالكامل عند كل تنقل
// (نفس الآلية المستخدمة في navigate أعلاه)
(function wrapInitialPage() {
    const host = document.getElementById('app');
    if (!host) return;
    appOptions.template = '<div class="swipex-page-root" style="display: contents" :key="pageKey">'
        + host.innerHTML + '</div>';
})();

swipexApp.mount("#app");
