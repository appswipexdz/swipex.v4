const appState = {
    // i18n: القيم الداخلية للحالات الثابتة (عربية) — تُستخدم مع statusLabel() للعرض فقط.
    // لا تُترجَم هذه القيم لأنها مفاتيح داخلية مخزَّنة في parcel.status.
    statusMap: {
        no_action: "دون إجراء",
        waiting: "في الإنتظار",
        delivered: "تم التسليم",
        closed: "مغلق",
        no_answer: "لا يرد",
        wrong_number: "رقم خاطئ",
        postponed: "مؤجل للغد",
        cancelled: "إلغاء الطلبية",
    },
    filters: { search: "", municipality: "", status: "", tag: "", favorite: false },
    directSearch: "",
    showFilters: false,
    whatsappLongPressTimer: null,
    whatsappLongPressTriggered: false,
    statusLongPressTimer: null,
    statusLongPressTriggered: false,
    statusLongPressStatus: null,
    quickStatusLongPressTimer: null,
    quickStatusLongPressTriggered: false,
    quickStatusLongPressStatus: null,
    selectionMode: false,
    selectedParcelIds: [],
    selectionPressTimer: null,
    selectionPressParcelId: null,
    selectionLongPressTriggered: false,
    isLoadingParcels: false,
    _parcelLoadingResolved: false,
    _parcelLoadingTimer: null,
    // ضغط زر السحب في البطاقة: يميّز ضغطة التوسيع السريعة عن السحب المستمر
    _dragHandleSuppressClick: false,
    _dragHandleMoved: false,
    _dragHandleLongPress: false,
    _dragHandleArmed: false,
    _dragHandlePressTimer: null,
    _dragHandlePressCleanup: null,
    showSelectionActions: false,
    drawerOpen: false,
    drawerDataExpanded: false,
    drawerYalidineExpanded: false,
    showAddModal: false,
    showImportSummary: false,
    showHistoryModal: false,
    currentHistory: null,
    statusModalParcel: null,
    // دائرة تأكيد "تم التسليم" المعلّقة في وسط البطاقة (حتى تُلغى أو تنتهي): { parcelId, x, y, token }
    pendingDeliveryConfirm: null,
    showMultiPieceModal: false,
    multiPieceModalParcel: null,
    parcels: [],
    sessionDate: null,
    newParcel: {
        tracking: "",
        receiver: "",
        phone: "",
        phone2: "",
        address: "",
        municipality: "",
        amount: "",
        content: "",
        sender: "",
        senderPhone: "",
        senderAddress: "",
        isMultiPiece: false,
        piecesCount: 1,
        subTrackings: [],
        openingAllowed: null,
        location: {
            label: "",
            address: "",
            lat: null,
            lng: null,
            mapsUrl: "",
            source: "manual",
            updatedAt: ""
        }
    },
    showPhone2Field: false,
    showSenderFields: false,
    showFabMenu: false,
showYalidineMenu: false,
    settings: { 
        themeMode: 'auto', 
        language: 'ar',
        // اتجاه الواجهة: 'auto' يتبع اللغة (العربية يمين، الفرنسية/الإنجليزية يسار)
        direction: 'auto',
        showDuplicates: true,
        smsTemplate: 'مرحبًا {اسم_المستلم}،\nمعكم خدمة التوصيل.\nطلبيتكم برقم التتبع {رقم_التتبع} جاهزة للاستلام.\nثمن الطرد مع التوصيل: {المبلغ} دج.\nشكرًا لكم!',
        whatsappTemplate: 'مرحبًا {اسم_المستلم}،\nطلبيتكم قد وصلت لدينا، ونحن نتواصل معكم الآن من أجل تحديد مكان الاستلام.\nالمبلغ المطلوب: {المبلغ} دج.\nشكرًا لكم!',
        tagsEnabled: false,
        tags: [],
        tagMetadata: {},
        smartTagSortingEnabled: false,
        cardTrackingEnabled: true,
        cardTintPercent: 12,
        // ميزة اختيارية: التوسيع من زر السحب فقط (معطّلة افتراضياً)
        expandHandleOnly: false,
        // ===== إعدادات سحب البطاقة (اتصال / ياليدين) =====
        // جهة السحب: 'normal' يمين=اتصال · 'swapped' يسار=اتصال (لمن يستخدم
        // باليد اليسرى أو يريد عكس الجهتين)
        swipeHandedness: 'normal',
        // حساسية السحب (عتبة التنفيذ بالبكسل): 'low' 96 · 'medium' 80 · 'high' 64
        swipeSensitivity: 'medium',
        // وضع الرقمين: 'chip' اتصال فوري بالرقم الأول + شريحة الرقم الثاني
        // · 'picker' نافذة الاختيار (السلوك القديم)
        swipeCallMode: 'chip',
        tagOrder: [],
        customStatuses: [],
        statusGroups: [],
        // قائمة عناوين المهام التي ينشئها المستخدم (تُستخدم في نافذة المهمة)
        taskTitles: [],
        smsContentLength: 10,
        smsOnStatusClosed: false,
        smsOnStatusNoAnswer: false,
        smsOnStatusWrongNumber: false,
        smsSaving: false,
        statusActionEnabled: {},
        smsStatusTemplate: 'مرحبًا {اسم_المستلم}،\nحاولنا التواصل معكم بخصوص طلبيتكم برقم {رقم_التتبع} ولم نتمكن من ذلك.\nيرجى التواصل معنا لاستلام طلبيتكم.\nشكرًا لكم!',
        smsWrongNumberTemplate: 'مرحبًا {اسم_المرسل}،\nنود إعلامكم أن رقم الهاتف الخاص بالطلبية رقم {رقم_التتبع} ({البلدية} - {الولاية}) غير صحيح.\nيرجى تزويدنا بالرقم الصحيح في أقرب وقت.\nشكرًا لكم!',
        statusOrder: [],
        deliveryConfirmEnabled: true,
        deliveryConfirmSeconds: 3,
        favoritePhones: [],
        favoritePhonesEnabled: false,
        bulkSmsEnabled: false,
        deliveryCueEnabled: true,
        archiveSyncEnabled: true
    },
    newCustomStatus: { name: '', color: '#9ca3af', icon: 'fa-tag' },
    statusGroupSelection: {},
    expandedStatusGroupId: null,
    // نافذة تأكيد تغيير الحالة مع SMS
    showStatusSmsConfirm: false,
    statusSmsConfirmParcel: null,
    statusSmsConfirmStatus: null,
    // نظام التمييز
    showTagsDropdown: false,
    showTagPicker: false,
    tagPickerParcelId: null,
    newTagInput: '',
    newTagForm: {
        name: '',
        color: '#8b5cf6',
        scope: 'global',
        municipality: ''
    },
    quickTagInput: '',
    quickTagForm: {
        name: '',
        color: '#8b5cf6',
        scope: 'global',
        municipality: ''
    },
    showQuickTagForm: false,
    importStats: { total: 0, new: 0, updated: 0, duplicates: 0, favorites: 0 },
    // نظام الإشعارات والتذكيرات
    showNotificationsPanel: false,
    notifications: [],
    // نظام المهام الجديد (الشكل الكامل في assets/js/taskStore.js)
    tasks: [],
    showReminderPicker: false,
    reminderPickerParcelId: null,
    reminderTime: { hour: '12', minute: '00' },
    notificationCheckInterval: null,
    _reminderSyncTimer: null,
    _reminderSyncSignature: null,
    _archiveStorageReady: false,
    _archiveStorageFailed: false,
    showNotificationHistory: false,
    toasts: [], // نظام الإشعارات المؤقتة
    statusList: [
        { name: "دون إجراء", color: "border-gray-300", dot: "bg-gray-400", icon: "fa-hourglass-start" },
        { name: "في الإنتظار", color: "border-orange-400", dot: "bg-orange-400", icon: "fa-clock" },
        { name: "تم التسليم", color: "border-green-500", dot: "bg-green-500", icon: "fa-check-circle" },
        { name: "مغلق", color: "border-yellow-400", dot: "bg-yellow-400", icon: "fa-phone-slash" },
        { name: "لا يرد", color: "border-yellow-400", dot: "bg-yellow-400", icon: "fa-phone-alt" },
        { name: "رقم خاطئ", color: "border-yellow-400", dot: "bg-yellow-400", icon: "fa-exclamation-triangle" },
        { name: "مؤجل للغد", color: "border-blue-400", dot: "bg-blue-400", icon: "fa-calendar-day" },
        { name: "إلغاء الطلبية", color: "border-red-500", dot: "bg-red-500", icon: "fa-times-circle" },
    ],
    sortableInstance: null,
    tagSortInstance: null,
    // أعلام سحب إعادة الترتيب (تُقرأ من handleScroll و initSortable لمنع
    // أي إعادة رسم أو إعادة تهيئة أثناء السحب)
    _sortDragging: false,
    _tagSortDragging: false,
    smartTagSortingPaused: false,
    _smartTagSortingTimer: null,
    // ملاحظة: إزاحة السحب (الاتصال/ياليدين) خرجت من هنا عمداً — تُخزَّن في
    // كائن عادي غير تفاعلي داخل methods.js وتُكتب مباشرة على DOM، حتى لا
    // يُعاد بناء قائمة الطرود (مئات البطاقات) في كل حدث touchmove.
    // شريحة «الرقم الثاني»: تظهر مؤقتاً بعد السحب للاتصال عند وجود رقمين.
    swipeSecondPhone: null,
    recognition: null,
    activeListeningId: null,
    voiceSearchActive: false,
    micConnected: false,
    isProcessingPdf: false,
    pdfProgress: "",
    initialSyncProgress: null,
    showMunicipalityDropdown: false,
    showScanner: false,
    scannerMode: null,
    lastScannedCode: null,
    scannedCodeCount: 0,
    isProcessingCode: false,
    showPhonePickerModal: false,
    phonePickerParcel: null,
    showQuickPhone2Modal: false,
    quickPhone2Parcel: null,
    quickPhone2Value: "",
    showLocationPickerModal: false,
    locationPickerParcel: null,
    locationPickerMap: null,
    locationPickerLat: null,
    locationPickerLng: null,
    showManualLocationModal: false,
    manualLocationParcelId: null,
    manualLocationText: "",
    noteModalParcel: null,
    noteModalParcelId: null,
    favInfoParcelId: null,
    lastScrollY: 0,
    headerHidden: false,
    showEditModal: false,
    editParcel: null,
    editParcelId: null,
    // تأكيد تعديل السعر
    showPriceConfirmModal: false,
    pendingPriceChange: null,
    showEditMunicipalityList: false,
    newFavoritePhone: '',
    newFavoriteName: '',
    newFavoriteMunicipality: '',
    settingsExpanded: {
        appearance: false,
        duplicates: false,
        tags: false,
        statuses: false,
        cards: false,
        sms: false,
        data: false,
        info: false,
        swipe: false,
        favoritePhones: false,
        password: false
    },
    showUserMenu: false,
    currentUser: null,
    settingsPasswordForm: {
        password: '',
        confirmPassword: ''
    },
    _firestoreLoaded: false,
    syncStatus: 'idle',
    _syncNowInProgress: false,
    // مفتاح تبديل الصفحة: يُستخدم كـ :key على جذر القالب
    // Force Vue to fully unmount/remount the page tree on SPA navigation,
    // otherwise components with static props (swipex-header) are reused stale.
    pageKey: 'home',
    // الصفحة الحالية — حالة تفاعلية وليست خاصية محسوبة، لأن
    // document.body.dataset غير تفاعلية فكانت القيمة تُخزَّن ولا تتحدث بعد تنقل SPA.
    appPage: (typeof document !== 'undefined' && document.body && document.body.dataset && document.body.dataset.page) || 'home',
    appUpdateAvailable: false,
    appUpdateInfo: null,
    // يُقرأ من النسخة التي حفظها عامل الخدمة سابقاً؛ القيمة الثابتة كانت
    // تُرجع التطبيق إلى "4.0" إلى أن ينجح الاتصال بعامل الخدمة.
    appVersion: (function () {
        try { return localStorage.getItem('swipex_app_version') || '4.0'; }
        catch (e) { return '4.0'; }
    })(),
    appUpdateApplying: false,
    appUpdateChecking: false,
    appUpdateDismissKey: '',
    _appUpdateFlowInitialized: false,
    _dirtyParcels: new Set(),
    _settingsDirty: false,
    _settingsLocalUpdatedAt: null,
    _settingsRevision: 0,
    _settingsSnapshot: null,
    _settingsChangedKeys: [],
    _settingsBackupRevision: 0,
    _lastPulledAt: null,
    _deviceId: null,
    showSmsEditor: false,
    smsEditorKey: '',
    smsEditorText: '',
    // متغيرات العمل دون إنترنت
    isOnline: navigator.onLine,
    firestorePersistence: false,
    // مستمع Firestore للمزامنة الفورية
    firestoreUnsub: null,
    // لوحة الإحصائيات
    showDashboard: false,
    showDailySummaryDetails: false,
    showGuide: false,
    guideExpanded: {},
    // وضع التركيز
    focusModeActive: false,
    focusModeIndex: 0,
    // الاحتفال المتدرّج عند التسليم
    deliveryMilestones: [10, 25, 50, 100], // عدّاد الطرود المُسلَّمة التي تُطلق احتفالاً
    celebrationPulse: null,      // { x, y, token } حلقة تأكيد محلية على البطاقة
    celebrationBurst: null,      // { x, y, token } دفعة قصاصات محصورة بالبطاقة
    celebrationMilestone: null,  // { count } شريط المحطة
    celebrationGoal: null,       // { count } بطاقة بلوغ هدف اليوم
    _celebrationToken: 0,
    _celebrationSeen: {},
    // Focus Mode extras
    focusEditingNotes: false,
    focusTouchStartX: 0,
    focusTouchDeltaX: 0,
    focusSwiping: false,
    focusAnimating: false,
    showStatusOrderModal: false,
    statusOrderList: [],
    showDeleteConfirm: false,
    deleteConfirmId: null,
    showBulkStatusModal: false,
    bulkStatusTargetName: '',
    showClearDataConfirm: false,
    // SMS جماعي
    showBulkSmsModal: false,
    bulkSmsFilter: 'all',
    bulkSmsStatusFilter: '',
    bulkSmsTagFilter: '',
    bulkSmsMunicipalityFilter: '',
    bulkSmsQueue: [],
    bulkSmsIndex: 0,
    bulkSmsSending: false,
    // Bottom Navigation (تعريفها في assets/js/shell.js)
    // Top Menu (three dots) — معرّف في assets/js/shell.js
    showTopMenu: false,
    // Progress bar compact mode
    progressBarCompact: false,
    // الأرشيف
    archiveSearch: '',
    archiveStatusFilter: '',
    archiveMunicipalityFilter: '',
    archiveTagFilter: '',
    archiveVisibleCount: 30,
    archivePageItems: [],
    archivePageCursor: null,
    archiveHasMore: false,
    archiveLoading: false,
    archiveError: '',
    archiveIndexMeta: null,
    archiveSearchIndexError: '',
    archivePendingEvents: [],
    archiveRequestId: 0,
    _archiveFilterTimer: null,
    _archiveCloudCursor: null,
    _archiveOutboxCursor: null,
    _archiveCloudBuffer: [],
    _archiveOutboxBuffer: [],
    _archiveCloudHasMore: false,
    _archiveOutboxHasMore: true,
    _archiveOutboxSyncPromise: null,
    _archiveSearchIndexPromise: null,
    _archiveCacheWarmQueue: null,
    _archiveCacheWarmTimer: null,
    _archiveOnlineHandler: null,
    _archivePersistenceBlocked: false,
    archiveIndicators: {},
    showArchiveExportDialog: false,
    // سجل العميل
    showCustomerHistory: false,
    customerHistoryParcel: null,
    customerHistoryData: [],
    customerHistoryPhoneSuggestions: [],
    customerHistoryLoading: false,
};

if (typeof window !== 'undefined') window.appState = appState;

// i18n/theme: تفضيلات الواجهة تُقرأ من localStorage قبل أول paint
// (assets/js/boot-prefs.js في <head>) وتُحقن هنا، لأن loadData()
// التي تقرأ 'swipex_pro_v2' لا تعمل إلا بعد تأكيد Firebase للمصادقة.
// بدون هذا الحقن يبقى language على 'ar' في أول render قبل أن تُحمّل بيانات المستخدم.
(function applyBootSpecs() {
    const specs = (typeof window !== 'undefined' && window.__swipexBootSpecs) || null;
    if (!specs) return;
    if (specs.language) appState.settings.language = specs.language;
    if (specs.direction) appState.settings.direction = specs.direction;
    if (specs.themeMode) appState.settings.themeMode = specs.themeMode;
})();
