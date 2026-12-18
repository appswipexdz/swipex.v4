// ============================================
// assets/js/methods.js
// جميع دوال التطبيق الرئيسية
// ============================================

const LOCAL_DATA_KEY = "swipex_pro_v2";
const LOCAL_ARCHIVE_KEY = "swipex_archive_v1";
const ARCHIVE_OUTBOX_DB_NAME = "swipex-archive-outbox";
const ARCHIVE_OUTBOX_STORE_NAME = "archiveEntries";
const PARCEL_ARCHIVE_CACHE_STORE_NAME = "parcelArchiveCache";
const PARCEL_ARCHIVE_COVERAGE_STORE_NAME = "parcelArchiveCoverage";
let archiveOutboxDbPromise = null;
let legacyArchiveFallback = null;
let legacyArchiveOutboxMigrationPromise = null;

function openArchiveOutboxDb() {
  if (!("indexedDB" in window)) {
    return Promise.reject(new Error("IndexedDB غير متاح لحفظ الأرشيف دون اتصال"));
  }
  if (archiveOutboxDbPromise) return archiveOutboxDbPromise;
  archiveOutboxDbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(ARCHIVE_OUTBOX_DB_NAME, 4);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(ARCHIVE_OUTBOX_STORE_NAME)) {
        const store = database.createObjectStore(ARCHIVE_OUTBOX_STORE_NAME, { keyPath: "tracking" });
        store.createIndex("archiveOrder", ["archiveSortAt", "tracking"], { unique: false });
        store.createIndex("phoneSearch", "phones", { unique: false, multiEntry: true });
      } else {
        const store = request.transaction.objectStore(ARCHIVE_OUTBOX_STORE_NAME);
        if (!store.indexNames.contains("archiveOrder")) {
          store.createIndex("archiveOrder", ["archiveSortAt", "tracking"], { unique: false });
        }
        if (!store.indexNames.contains("phoneSearch")) {
          store.createIndex("phoneSearch", "phones", { unique: false, multiEntry: true });
        }
      }
      if (!database.objectStoreNames.contains(PARCEL_ARCHIVE_CACHE_STORE_NAME)) {
        database.createObjectStore(PARCEL_ARCHIVE_CACHE_STORE_NAME, { keyPath: "tracking" });
      }
      if (!database.objectStoreNames.contains(PARCEL_ARCHIVE_COVERAGE_STORE_NAME)) {
        database.createObjectStore(PARCEL_ARCHIVE_COVERAGE_STORE_NAME, { keyPath: "tracking" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("تعذر فتح مخزن الأرشيف المحلي"));
    request.onblocked = () => reject(new Error("مخزن الأرشيف المحلي مشغول في نافذة أخرى"));
  }).catch((error) => {
    archiveOutboxDbPromise = null;
    throw error;
  });
  return archiveOutboxDbPromise;
}

function archiveOutboxEventId(tracking, event) {
  if (event.eventId) return event.eventId;
  const identity = tracking + "|" + JSON.stringify(event);
  let hash = 2166136261;
  for (let i = 0; i < identity.length; i += 1) {
    hash ^= identity.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return "archive-" + (hash >>> 0).toString(36);
}

function mergeArchiveOutboxRecord(existing, incoming) {
  const events = [
    ...((existing && existing.entry && Array.isArray(existing.entry.events) && existing.entry.events.length)
      ? existing.entry.events
      : (existing && existing.entry && existing.entry.latest ? [existing.entry.latest] : [])),
    ...((incoming && incoming.entry && Array.isArray(incoming.entry.events) && incoming.entry.events.length)
      ? incoming.entry.events
      : (incoming && incoming.entry && incoming.entry.latest ? [incoming.entry.latest] : [])),
  ];
  const unique = new Map();
  events.forEach((event) => {
    if (!event) return;
    const id = event.eventId || archiveOutboxEventId(incoming.tracking, event);
    unique.set(id, { ...event, eventId: id });
  });
  const sortedEvents = Array.from(unique.values()).sort((left, right) =>
    new Date(right.lastUpdate || right.statusUpdatedAt || 0) -
    new Date(left.lastUpdate || left.statusUpdatedAt || 0),
  );
  const latest = sortedEvents[0] || (incoming.entry && incoming.entry.latest) || null;
  return {
    tracking: incoming.tracking,
    entry: { events: sortedEvents, latest },
    phones: Array.from(new Set([latest && latest.phone, latest && latest.phone2].filter(Boolean).map(String))),
    archiveSortAt: Number(
      (latest && new Date(latest.lastUpdate || latest.statusUpdatedAt || 0).getTime()) ||
      incoming.archiveSortAt ||
      0,
    ),
    updatedAt: Date.now(),
  };
}

function writeArchiveOutboxEntries(entries) {
  return openArchiveOutboxDb().then(async (database) => {
    for (let offset = 0; offset < entries.length; offset += 400) {
      let safeEntries;
      try {
        safeEntries = entries.slice(offset, offset + 400)
          .map((entry) => JSON.parse(JSON.stringify(entry)));
      } catch (error) {
        const serializationError = new Error("تعذر تحويل بيانات الأرشيف إلى سجل محلي قابل للحفظ");
        serializationError.cause = error;
        throw serializationError;
      }
      await new Promise((resolve, reject) => {
        const transaction = database.transaction(ARCHIVE_OUTBOX_STORE_NAME, "readwrite");
        const store = transaction.objectStore(ARCHIVE_OUTBOX_STORE_NAME);
        let callbackError = null;
        safeEntries.forEach((incoming) => {
          const request = store.get(incoming.tracking);
          request.onsuccess = () => {
            try {
              store.put(mergeArchiveOutboxRecord(request.result, incoming));
            } catch (error) {
              callbackError = error;
              console.error("تعذر إدراج سجل الأرشيف المحلي:", error);
              transaction.abort();
            }
          };
        });
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error || new Error("تعذر حفظ الأرشيف المحلي"));
        transaction.onabort = () => reject(transaction.error || new Error("أُلغي حفظ الأرشيف المحلي"));
      });
    }
  });
}

function readArchiveOutboxBatch(limit = 30) {
  return openArchiveOutboxDb().then((database) => new Promise((resolve, reject) => {
    const transaction = database.transaction(ARCHIVE_OUTBOX_STORE_NAME, "readonly");
    const request = transaction.objectStore(ARCHIVE_OUTBOX_STORE_NAME).getAll(undefined, limit);
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error || new Error("تعذر قراءة الأرشيف المحلي المعلّق"));
  }));
}

function readArchiveOutboxEntries(trackings) {
  return openArchiveOutboxDb().then((database) => new Promise((resolve, reject) => {
    const transaction = database.transaction(ARCHIVE_OUTBOX_STORE_NAME, "readonly");
    const store = transaction.objectStore(ARCHIVE_OUTBOX_STORE_NAME);
    const records = [];
    trackings.forEach((tracking) => {
      const request = store.get(tracking);
      request.onsuccess = () => {
        if (request.result) records.push(request.result);
      };
    });
    transaction.oncomplete = () => resolve(records);
    transaction.onerror = () => reject(transaction.error || new Error("تعذر قراءة الأرشيف المحلي"));
  }));
}

function readArchiveOutboxByPhones(phones) {
  return openArchiveOutboxDb().then((database) => new Promise((resolve, reject) => {
    const transaction = database.transaction(ARCHIVE_OUTBOX_STORE_NAME, "readonly");
    const index = transaction.objectStore(ARCHIVE_OUTBOX_STORE_NAME).index("phoneSearch");
    const records = new Map();
    Array.from(new Set((phones || []).filter(Boolean).map(String))).forEach((phone) => {
      const request = index.getAll(phone);
      request.onsuccess = () => request.result.forEach((record) => records.set(record.tracking, record));
    });
    transaction.oncomplete = () => resolve(Array.from(records.values()));
    transaction.onerror = () => reject(transaction.error || new Error("تعذر البحث في الأرشيف المحلي"));
  }));
}

function readArchiveOutboxPage(cursor, limit = 30) {
  return openArchiveOutboxDb().then((database) => new Promise((resolve, reject) => {
    const transaction = database.transaction(ARCHIVE_OUTBOX_STORE_NAME, "readonly");
    const index = transaction.objectStore(ARCHIVE_OUTBOX_STORE_NAME).index("archiveOrder");
    const range = cursor
      ? IDBKeyRange.upperBound([cursor.archiveSortAt, cursor.tracking], true)
      : null;
    const request = index.openCursor(range, "prev");
    const records = [];
    let nextCursor = null;
    let reachedLimit = false;
    request.onsuccess = () => {
      const item = request.result;
      if (reachedLimit) {
        resolve({ records, cursor: nextCursor, hasMore: !!item });
        return;
      }
      if (!item) {
        resolve({ records, cursor: nextCursor, hasMore: false });
        return;
      }
      records.push(item.value);
      nextCursor = { archiveSortAt: item.value.archiveSortAt || 0, tracking: item.value.tracking };
      if (records.length >= limit) {
        reachedLimit = true;
        item.continue();
        return;
      }
      item.continue();
    };
    request.onerror = () => reject(request.error || new Error("تعذر قراءة صفحة الأرشيف المحلي"));
  }));
}

function deleteArchiveOutboxEntries(trackings) {
  return openArchiveOutboxDb().then((database) => new Promise((resolve, reject) => {
    const transaction = database.transaction(ARCHIVE_OUTBOX_STORE_NAME, "readwrite");
    const store = transaction.objectStore(ARCHIVE_OUTBOX_STORE_NAME);
    trackings.forEach((tracking) => store.delete(tracking));
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("تعذر حذف سجل الأرشيف المرفوع"));
    transaction.onabort = () => reject(transaction.error || new Error("أُلغي حذف سجل الأرشيف المرفوع"));
  }));
}

function writeParcelArchiveCacheEntries(entries) {
  const safeEntries = entries.map((entry) => JSON.parse(JSON.stringify(entry)));
  return openArchiveOutboxDb().then(async (database) => {
    for (let offset = 0; offset < safeEntries.length; offset += 300) {
      await new Promise((resolve, reject) => {
        const transaction = database.transaction(PARCEL_ARCHIVE_CACHE_STORE_NAME, "readwrite");
        const store = transaction.objectStore(PARCEL_ARCHIVE_CACHE_STORE_NAME);
        let callbackError = null;
        safeEntries.slice(offset, offset + 300).forEach((incoming) => {
          const request = store.get(incoming.tracking);
          request.onsuccess = () => {
            try {
              const existing = request.result;
              const merged = mergeArchiveOutboxRecord(existing, incoming);
              merged.owners = Array.from(new Set([
                ...((existing && existing.owners) || []),
                ...((incoming && incoming.owners) || []),
              ]));
              store.put(merged);
            } catch (error) {
              callbackError = error;
              transaction.abort();
            }
          };
        });
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(callbackError || transaction.error || new Error("تعذر حفظ سجل الأرشيف المرتبط محلياً"));
        transaction.onabort = () => reject(callbackError || transaction.error || new Error("أُلغيت معاملة حفظ سجل الأرشيف المرتبط"));
      });
    }
  });
}

function countArchiveOutboxEntries() {
  return openArchiveOutboxDb().then((database) => new Promise((resolve, reject) => {
    const transaction = database.transaction(ARCHIVE_OUTBOX_STORE_NAME, "readonly");
    const request = transaction.objectStore(ARCHIVE_OUTBOX_STORE_NAME).count();
    request.onsuccess = () => resolve(request.result || 0);
    request.onerror = () => reject(request.error || new Error("تعذر إحصاء الأرشيف المحلي"));
  }));
}

function readParcelArchiveCache(predicate) {
  return openArchiveOutboxDb().then((database) => new Promise((resolve, reject) => {
    const transaction = database.transaction(PARCEL_ARCHIVE_CACHE_STORE_NAME, "readonly");
    const request = transaction.objectStore(PARCEL_ARCHIVE_CACHE_STORE_NAME).openCursor();
    const records = [];
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      if (predicate(cursor.value)) records.push(cursor.value);
      cursor.continue();
    };
    transaction.oncomplete = () => resolve(records);
    transaction.onerror = () => reject(transaction.error || new Error("تعذر قراءة ذاكرة الأرشيف المرتبط"));
  }));
}

function clearParcelArchiveCache() {
  return openArchiveOutboxDb().then((database) => new Promise((resolve, reject) => {
    const transaction = database.transaction(
      [PARCEL_ARCHIVE_CACHE_STORE_NAME, PARCEL_ARCHIVE_COVERAGE_STORE_NAME],
      "readwrite",
    );
    transaction.objectStore(PARCEL_ARCHIVE_CACHE_STORE_NAME).clear();
    transaction.objectStore(PARCEL_ARCHIVE_COVERAGE_STORE_NAME).clear();
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("تعذر تنظيف ذاكرة الأرشيف المرتبط"));
    transaction.onabort = () => reject(transaction.error || new Error("أُلغيت معاملة تنظيف ذاكرة الأرشيف المرتبط"));
  }));
}

function pruneParcelArchiveCache(activeTrackings) {
  const active = new Set(activeTrackings);
  return openArchiveOutboxDb().then((database) => new Promise((resolve, reject) => {
    const transaction = database.transaction(
      [PARCEL_ARCHIVE_CACHE_STORE_NAME, PARCEL_ARCHIVE_COVERAGE_STORE_NAME],
      "readwrite",
    );
    const store = transaction.objectStore(PARCEL_ARCHIVE_CACHE_STORE_NAME);
    const request = store.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      const record = cursor.value;
      const owners = (record.owners || []).filter((owner) => active.has(owner));
      if (!owners.length) cursor.delete();
      else if (owners.length !== record.owners.length) cursor.update({ ...record, owners });
      cursor.continue();
    };
    const coverageStore = transaction.objectStore(PARCEL_ARCHIVE_COVERAGE_STORE_NAME);
    const coverageRequest = coverageStore.openCursor();
    coverageRequest.onsuccess = () => {
      const cursor = coverageRequest.result;
      if (!cursor) return;
      if (!active.has(cursor.value.tracking)) cursor.delete();
      cursor.continue();
    };
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("تعذر تنظيف روابط الأرشيف المحلي"));
  }));
}

function readParcelArchiveCoverage(trackings) {
  return openArchiveOutboxDb().then((database) => new Promise((resolve, reject) => {
    const transaction = database.transaction(PARCEL_ARCHIVE_COVERAGE_STORE_NAME, "readonly");
    const store = transaction.objectStore(PARCEL_ARCHIVE_COVERAGE_STORE_NAME);
    const records = [];
    trackings.forEach((tracking) => {
      const request = store.get(tracking);
      request.onsuccess = () => {
        if (request.result) records.push(request.result);
      };
    });
    transaction.oncomplete = () => resolve(records);
    transaction.onerror = () => reject(transaction.error || new Error("تعذر قراءة حالة ذاكرة الأرشيف"));
  }));
}

function writeParcelArchiveCoverage(records) {
  return openArchiveOutboxDb().then((database) => new Promise((resolve, reject) => {
    const transaction = database.transaction(PARCEL_ARCHIVE_COVERAGE_STORE_NAME, "readwrite");
    const store = transaction.objectStore(PARCEL_ARCHIVE_COVERAGE_STORE_NAME);
    records.forEach((record) => store.put({ ...record, checkedAt: Date.now() }));
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("تعذر حفظ حالة ذاكرة الأرشيف"));
  }));
}

function replaceParcelArchiveCacheOwnerLinks(entries, ownerTrackings) {
  const safeEntries = entries.map((entry) => JSON.parse(JSON.stringify(entry)));
  const ownersToReplace = new Set(ownerTrackings);
  return openArchiveOutboxDb().then((database) => new Promise((resolve, reject) => {
    const transaction = database.transaction(PARCEL_ARCHIVE_CACHE_STORE_NAME, "readwrite");
    const store = transaction.objectStore(PARCEL_ARCHIVE_CACHE_STORE_NAME);
    const allRequest = store.getAll();
    allRequest.onsuccess = () => {
      const existingByTracking = new Map();
      (allRequest.result || []).forEach((record) => {
        const owners = (record.owners || []).filter((owner) => !ownersToReplace.has(owner));
        if (owners.length) {
          const updated = { ...record, owners };
          existingByTracking.set(record.tracking, updated);
          store.put(updated);
        } else {
          store.delete(record.tracking);
        }
      });
      safeEntries.forEach((incoming) => {
        const existing = existingByTracking.get(incoming.tracking);
        const merged = mergeArchiveOutboxRecord(existing, incoming);
        merged.owners = Array.from(new Set([
          ...((existing && existing.owners) || []),
          ...((incoming && incoming.owners) || []),
        ]));
        store.put(merged);
      });
    };
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("تعذر تحديث روابط سجل الأرشيف المحلي"));
    transaction.onabort = () => reject(transaction.error || new Error("أُلغيت معاملة تحديث روابط سجل الأرشيف"));
  }));
}

// ============================================
// محرّك سحب البطاقة (اتصال · ياليدين)
// --------------------------------------------
// كائن عادي غير تفاعلي: لا يمرّ عبر Vue، فلا تُعاد بناء قائمة الطرود
// (مئات البطاقات × مئات الروابط) في كل حدث touchmove. كل ما يُكتب أثناء
// السحب يذهب مباشرة إلى DOM داخل requestAnimationFrame — إطار واحد كحدّ
// أقصى لكل إطار عرض. الحالة التفاعلية تُستدعى مرّتين فقط: عند البدء وعند
// الانتهاء.
// ============================================
const SWIPE = {
  id: null, // معرّف الطرد قيد السحب
  touchId: null, // معرّف الإصبع (لتجاهل الأصابع الإضافية)
  el: null, // عنصر .card-content
  host: null, // العنصر الأب (يحمل الأهداف الخلفية ومتغيّر التقدّم)
  bgCall: null, // الحافة اليسرى (تُكشف عند السحب يميناً — محتواها يتبع جهة السحب)
  bgYalidine: null, // الحافة اليمنى (تُكشف عند السحب يساراً — محتواها يتبع جهة السحب)
  startX: 0,
  startY: 0,
  w: 0, // عرض البطاقة عند بدء السحب (يُقرأ مرّة واحدة لا كل إطار)
  dx: 0, // الإزاحة المطبَّقة بعد الممانعة المطاطية
  rawDx: 0, // الإزاحة الخام القادمة من الإصبع
  lastP: -1, // آخر نسبة إنجاز كُتبت (لتجاهل التكرار)
  axis: null, // 'x' | 'y' | null — قفل المحور بعد أول حركة واضحة
  armed: false, // تجاوز العتبة (نبضة + تكبير أيقونة الهدف)
  raf: 0, // معرّف إطار الرسم المجدول
  lastX: 0,
  lastT: 0,
  velocity: 0, // سرعة الإصبع بالبكسل/مللي ثانية (للكشف عن السحب السريع)
  suppressClickUntil: 0, // منع النقرة المتبقيّة بعد تنفيذ إجراء السحب
  secondPhoneTimer: 0, // مؤقّت إخفاء شريحة الرقم الثاني
};

const appMethods = {
  // ========== UI & Toasts ==========
  finishParcelLoading() {
    this._parcelLoadingResolved = true;
    this.isLoadingParcels = false;
    if (this._parcelLoadingTimer) {
      clearTimeout(this._parcelLoadingTimer);
      this._parcelLoadingTimer = null;
    }
  },

  showToast(message, type = 'info', duration = 3000) {
    const id = Date.now();
    this.toasts.push({ id, message, type });
    
    // إزالة التوست بعد المدة المحددة
    setTimeout(() => {
      this.toasts = this.toasts.filter(t => t.id !== id);
    }, duration);

    // إضافة لإشعارات النظام الدائمة أيضاً
    if (type === 'error' || type === 'success') {
      this.addNotification({
        title: type === 'error'
          ? (this.t ? this.t('msg.notify_title_error') : 'خطأ')
          : (this.t ? this.t('msg.notify_title_success') : 'نجاح'),
        message: message,
        type: type,
        time: new Date().toISOString()
      });
    }
  },

  // ========== Scroll Header ==========
  handleScroll() {
    // أثناء سحب إعادة الترتيب (طرود/تمييزات): لا تحديثات تفاعلية إطلاقاً.
    // التمرير التلقائي أثناء السحب يُطلق عشرات أحداث التمرير في الثانية،
    // وأي تغيير حالة هنا يعني إعادة رسم القائمة كاملة في كل إطار → تجمّد.
    if (this._sortDragging || this._tagSortDragging) {
      this.lastScrollY = window.scrollY;
      return;
    }
    const currentScrollY = window.scrollY;
    const hideHeader = currentScrollY > this.lastScrollY && currentScrollY > 80;
    const compact = currentScrollY > 50;
    // تحديث مشروط بالقيمة: تجنّب إعادة رسم كاملة عند كل حدث تمرير
    if (this.headerHidden !== hideHeader) this.headerHidden = hideHeader;
    if (this.progressBarCompact !== compact) this.progressBarCompact = compact;
    this.lastScrollY = currentScrollY;
  },

  // ========== Theme Methods ==========
  setTheme(mode) {
    this.settings.themeMode = mode;
    this.applyTheme();
    this.saveSettings();
  },

  applyTheme() {
    const body = document.body;
    const html = document.documentElement;
    body.classList.remove("dark-mode");
    html.classList.remove("dark");

    if (this.settings.themeMode === "dark") {
      body.classList.add("dark-mode");
      html.classList.add("dark");
    } else if (
      this.settings.themeMode === "auto" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches
    ) {
      body.classList.add("dark-mode");
      html.classList.add("dark");
    }
  },

  // ========== i18n / اللغة ==========
  // ترجمة طبقة عرض فقط: قيمة status المخزَّنة تبقى عربية دائماً (مفتاح داخلي).
  t(key, params) {
    const fallbackLang = window.i18nDefaultLang || "ar";
    const lang = (this.settings && this.settings.language) || fallbackLang;
    const registry = window.i18nRegistry || {};
    const pick = (code) => {
      const entry = registry[code];
      if (!entry) return null;
      const pack = typeof entry === "function" ? entry() : entry;
      return pack && pack.strings ? pack.strings : null;
    };
    const dict = pick(lang) || {};
    const fallback = pick(fallbackLang) || {};
    let text = dict[key] || fallback[key] || key;
    if (params) {
      Object.keys(params).forEach((p) => {
        text = text.split("{{" + p + "}}").join(params[p]);
      });
    }
    return text;
  },

  // خريطة أسماء الحالات الثابتة (العربية = المفتاح الداخلي المخزَّن) -> مفاتيح العرض
  statusLabel(statusName) {
    const map = {
      "دون إجراء": "status.no_action",
      "في الإنتظار": "status.waiting",
      "تم التسليم": "status.delivered",
      "مغلق": "status.closed",
      "لا يرد": "status.no_answer",
      "رقم خاطئ": "status.wrong_number",
      "مؤجل للغد": "status.postponed",
      "إلغاء الطلبية": "status.cancelled",
    };
    const key = map[statusName];
    // حالة مخصَّصة (غير موجودة في الخريطة الثابتة أعلاه) تُعرَض كما كتبها المستخدم، بلا ترجمة
    return key ? this.t(key) : statusName;
  },

  // i18n: اللغة الفعلية المستخدمة لتنسيق التواريخ والأرقام
  currentLocale() {
    const fallbackLang = window.i18nDefaultLang || "ar";
    const lang = (this.settings && this.settings.language) || fallbackLang;
    const registry = window.i18nRegistry || {};
    const entry = registry[lang] || registry[fallbackLang];
    const pack = entry ? (typeof entry === "function" ? entry() : entry) : null;
    const meta = (pack && pack.meta) || {};
    const locale = meta.locale || (meta.code === "fr" ? "fr-DZ" : meta.code === "en" ? "en-GB" : "ar-DZ");
    try {
      // some environments lack full ICU data — validate before using it
      new Date().toLocaleDateString(locale);
      return locale;
    } catch (e) {
      return fallbackLang === "fr" ? "fr-DZ" : fallbackLang === "en" ? "en-GB" : "ar-DZ";
    }
  },

  // i18n: دورة الساعة حسب اللغة — العربية 12 ساعة (ص/م)، الفرنسية والإنجليزية 24 ساعة
  hourCycle() {
    const fallbackLang = window.i18nDefaultLang || "ar";
    const registry = window.i18nRegistry || {};
    const lang = (this.settings && this.settings.language) || fallbackLang;
    const code = registry[lang] ? lang : fallbackLang;
    return code === "ar" ? "h12" : "h23";
  },

  setLanguage(lang) {
    if (!window.i18nRegistry || !window.i18nRegistry[lang]) return;
    this.settings.language = lang;
    this.applyLanguageDirection();
    this.saveSettings();
  },

  // i18n/dir: اتجاه الواجهة الفعّال.
  // 'rtl' | 'ltr' من الإعداد مباشرة، أما 'auto' فيتبع لغة الواجهة
  // (العربية من اليمين، الفرنسية والإنجليزية من اليسار).
  resolvedDirection() {
    const pref = (((this.settings || {}).direction) || "auto").toLowerCase();
    if (pref === "rtl" || pref === "ltr") return pref;
    const fallbackLang = window.i18nDefaultLang || "ar";
    const lang = (this.settings && this.settings.language) || fallbackLang;
    const registry = window.i18nRegistry || {};
    const entry = registry[lang] || registry[fallbackLang];
    const pack = entry ? (typeof entry === "function" ? entry() : entry) : null;
    const meta = (pack && pack.meta) || { dir: "rtl" };
    return (meta.dir || "rtl") === "ltr" ? "ltr" : "rtl";
  },

  setDirection(dir) {
    this.settings.direction = dir === "rtl" || dir === "ltr" ? dir : "auto";
    this.applyLanguageDirection();
    this.saveSettings();
  },

  applyLanguageDirection() {
    if (typeof document === "undefined") return;
    const fallbackLang = window.i18nDefaultLang || "ar";
    const lang = (this.settings && this.settings.language) || fallbackLang;
    const registry = window.i18nRegistry || {};
    const entry = registry[lang] || registry[fallbackLang];
    const pack = entry ? (typeof entry === "function" ? entry() : entry) : null;
    const meta = (pack && pack.meta) || { code: fallbackLang, dir: "rtl" };
    const html = document.documentElement;
    if (html) {
      html.setAttribute("lang", meta.code || fallbackLang);
      html.setAttribute("dir", this.resolvedDirection());
    }
  },

  // ========== Clipboard ==========
  copyTracking(tracking) {
    navigator.clipboard
      .writeText(tracking)
      .then(() => {
        const beep = new Audio(
          "data:audio/wav;base64,UklGRnoGAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQoGAACBhYqFbF1fdJivrJBhNjVgodDbq2EcBj+a2/LDciUFLIHO8tiJNwgZaLvt559NEAxQp+PwtmMcBjiR1/LMeSwFJHfH8N2QQAoUXrTp66hVFApGn+DyvmwhBTGH0fPTgjMGHm7A7+OZURE=",
        );
        beep.play().catch(() => {});
      })
      .catch(() => {});
  },

  // ========== Data Management ==========
  _cloudLoadPromise: null,
  _debouncedSaveTimeout: null,

  debouncedSaveData() {
    if (this._debouncedSaveTimeout) clearTimeout(this._debouncedSaveTimeout);
    this._debouncedSaveTimeout = setTimeout(() => {
      this._debouncedSaveTimeout = null;
      this.saveData();
    }, 1500);
  },

  _nowTimestamp() {
    const d = new Date();
    const date = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    const time = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') + ':' + String(d.getSeconds()).padStart(2, '0');
    return date + 'T' + time;
  },

  // مساعدة موحّدة لترقيم أي طرد كمُعدَّل محلياً:
  // تضبط updatedAt + _localUpdatedAt وتضيف tracking إلى _dirtyParcels
  // حتى يصل التعديل إلى Firestore عبر pushDirtyParcels دون انتظار حقل آخر.
  markParcelDirty(parcel) {
    if (!parcel) return null;
    const tracking = (parcel.tracking || '').trim();
    parcel.updatedAt = new Date().toISOString();
    parcel._localUpdatedAt = Date.now();
    if (tracking && this._dirtyParcels) this._dirtyParcels.add(tracking);
    return tracking || null;
  },

  // كتابة localStorage مؤجّلة لتفادي عمليات JSON.stringify المتتالية
  // أثناء المزامنة اللحظية (تطبيق تسجيلات V2 متتالية دفعة واحدة).
  _syncLocalStorageTimer: null,
  debouncedSyncLocalStorage() {
    if (this._syncLocalStorageTimer) clearTimeout(this._syncLocalStorageTimer);
    this._syncLocalStorageTimer = setTimeout(() => {
      this._syncLocalStorageTimer = null;
      this.syncLocalStorage();
    }, 400);
  },

  // تأجيل المزامنة السحابية للخلفية حتى تصبح الواجهة قابلة للاستخدام
  // (ابدأ فوراً بعد تفرّغ حلقة الأحداث - لا يُنتظر عليها قبل عرض الواجهة).
  _backgroundSyncQueued: false,
  _backgroundSyncAttempts: 0,
  scheduleBackgroundSync() {
    if (this._backgroundSyncQueued) return;
    this._backgroundSyncQueued = true;
    setTimeout(() => {
      this._backgroundSyncQueued = false;
      if (firestoreSync.isAvailable()) {
        this._backgroundSyncAttempts = 0;
        this.loadFromCloud()
          .then(() => {
            if (!this.initialSyncProgress) this.syncStatus = "synced";
          })
          .catch((e) => {
            console.error("❌ فشل المزامنة الخلفية:", e);
            if (!this.initialSyncProgress) this.syncStatus = "error";
            this.finishParcelLoading();
          });
      } else if (this._backgroundSyncAttempts < 5 && !document.hidden) {
        // المصادقة/الاتصال قد لا يزالان قيد التحضير: أعد المحاولة بفترات قصيرة
        this._backgroundSyncAttempts++;
        setTimeout(() => this.scheduleBackgroundSync(), 1200);
      } else {
        this._backgroundSyncAttempts = 0;
        firestoreSync._initialLoadDone = true;
        this.finishParcelLoading();
      }
    }, 0);
  },

  // تفعيل مستمعات V2 مبكرًا والاستمرار بها في الخلفية
  initV2Listeners() {
    if (!firestoreSync.isAvailable()) return;
    try {
      if (!this._v2ParcelsUnsub) {
        this._v2ParcelsUnsub = firestoreSync.listenToParcelsV2((id, data, type) => {
          this.applyIncomingParcelChange(id, data, type);
        });
        console.log("✓ تم تفعيل مستمع V2 للطرود الفردية");
      }
    } catch (e) {
      console.error('initV2Listeners:', e);
    }
  },

  initDeviceId() {
    if (this._deviceId) return;
    let id = localStorage.getItem('swipex_device_id');
    if (!id) {
      id = (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : 'dev_' + Date.now() + '_' + Math.random().toString(36).slice(2, 11);
      localStorage.setItem('swipex_device_id', id);
    }
    this._deviceId = id;
  },

  createEmptyLocation() {
    return {
      label: "",
      address: "",
      lat: null,
      lng: null,
      mapsUrl: "",
      source: "manual",
      updatedAt: "",
    };
  },

  _normalizeCoord(value) {
    if (value === null || value === undefined || value === "") return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  },

  _isAbsoluteUrl(value) {
    return /^https?:\/\//i.test((value || "").trim());
  },

  normalizeLocation(location) {
    const base = this.createEmptyLocation();
    if (!location) return base;

    if (typeof location === "string") {
      const text = location.trim();
      if (!text) return base;
      return {
        ...base,
        address: this._isAbsoluteUrl(text) ? "" : text,
        mapsUrl: this._isAbsoluteUrl(text)
          ? text
          : `https://www.openstreetmap.org/search?query=${encodeURIComponent(text)}`,
      };
    }

    const normalized = {
      ...base,
      ...location,
      label: (location.label || "").trim(),
      address: (location.address || "").trim(),
      mapsUrl: (location.mapsUrl || "").trim(),
      source: (location.source || "manual").trim() || "manual",
      updatedAt: location.updatedAt || "",
      lat: this._normalizeCoord(location.lat),
      lng: this._normalizeCoord(location.lng),
    };

    if (!normalized.mapsUrl) {
      if (normalized.lat !== null && normalized.lng !== null) {
        normalized.mapsUrl = `https://www.google.com/maps/search/?api=1&query=${normalized.lat},${normalized.lng}`;
      } else if (this._isAbsoluteUrl(normalized.address)) {
        normalized.mapsUrl = normalized.address;
        normalized.address = "";
      } else if (normalized.address) {
        normalized.mapsUrl = `https://www.openstreetmap.org/search?query=${encodeURIComponent(normalized.address)}`;
      }
    }

    if (!normalized.updatedAt && (normalized.label || normalized.address || normalized.mapsUrl || normalized.lat !== null || normalized.lng !== null)) {
      normalized.updatedAt = new Date().toISOString();
    }

    return normalized;
  },

  normalizeArchiveEntry(entry) {
    if (!entry || typeof entry !== "object") return { location: this.createEmptyLocation() };
    return {
      ...entry,
      location: this.normalizeLocation(entry.location),
      isMultiPiece: !!entry.isMultiPiece,
      piecesCount: typeof entry.piecesCount === "number" ? entry.piecesCount : 1,
      subTrackings: Array.isArray(entry.subTrackings) ? entry.subTrackings : [],
      // null = غير معروف (طرود قديمة)، true/false = محدد
      openingAllowed: typeof entry.openingAllowed === "boolean"
        ? entry.openingAllowed
        : null,
    };
  },

  normalizeArchiveMap(archiveMap) {
    const normalized = {};
    Object.entries(archiveMap || {}).forEach(([tracking, entry]) => {
      if (!entry) return;
      const events = this.getRawArchiveEvents(entry);
      if (events.length === 0) return;
      const latest = !Array.isArray(entry) && entry.latest
        ? entry.latest
        : events.reduce((current, event) => {
          if (!current) return event;
          return new Date(event.lastUpdate || 0) > new Date(current.lastUpdate || 0)
            ? event
            : current;
        }, null);
      normalized[tracking] = {
        events,
        latest: this.normalizeArchiveEntry(latest),
      };
    });
    return normalized;
  },

  getRawArchiveEvents(archiveEntry) {
    if (!archiveEntry) return [];
    if (Array.isArray(archiveEntry)) return archiveEntry.filter(Boolean);
    if (Array.isArray(archiveEntry.events)) {
      const events = archiveEntry.events.filter(Boolean);
      return events.length ? events : (archiveEntry.latest ? [archiveEntry.latest] : []);
    }
    return [archiveEntry];
  },

  mergeArchiveEntries(localArchive, cloudArchive) {
    const merged = {};
    const allTrackings = new Set([
      ...Object.keys(localArchive || {}),
      ...Object.keys(cloudArchive || {}),
    ]);
    allTrackings.forEach((tracking) => {
      const localEntry = localArchive ? localArchive[tracking] : null;
      const cloudEntry = cloudArchive ? cloudArchive[tracking] : null;
      const localEvents = this.getRawArchiveEvents(localEntry);
      const cloudEvents = this.getRawArchiveEvents(cloudEntry);
      const allEvents = [...localEvents];
      const eventTimestamps = new Set(localEvents.map((event) => event.lastUpdate));
      let changed = !localEntry;
      cloudEvents.forEach((ce) => {
        if (!eventTimestamps.has(ce.lastUpdate)) {
          allEvents.push(ce);
          eventTimestamps.add(ce.lastUpdate);
          changed = true;
        }
      });
      if (allEvents.length === 0) return;
      if (!changed) {
        merged[tracking] = localEntry;
        return;
      }
      const normalizedEvents = allEvents.sort(
        (a, b) => new Date(b.lastUpdate || 0) - new Date(a.lastUpdate || 0),
      );
      merged[tracking] = {
        events: normalizedEvents,
        latest: this.normalizeArchiveEntry(normalizedEvents[0]),
      };
    });
    return merged;
  },

  archiveMapsEqual(left, right) {
    const leftKeys = Object.keys(left || {});
    const rightArchive = right || {};
    if (leftKeys.length !== Object.keys(rightArchive).length) return false;
    return leftKeys.every((tracking) => left[tracking] === rightArchive[tracking]);
  },

  getArchiveEvents(archiveEntry) {
    if (!archiveEntry) return [];
    let events = [];
    if (Array.isArray(archiveEntry)) {
      events = archiveEntry.map((event) => this.normalizeArchiveEntry(event));
    } else if (archiveEntry.events && Array.isArray(archiveEntry.events)) {
      const source = archiveEntry.events.length
        ? archiveEntry.events
        : (archiveEntry.latest ? [archiveEntry.latest] : []);
      events = source.map((event) => this.normalizeArchiveEntry(event));
    } else {
      events = [this.normalizeArchiveEntry(archiveEntry)];
    }
    events = events.filter(Boolean).sort((a, b) => new Date(b.lastUpdate || 0) - new Date(a.lastUpdate || 0));
    return events;
  },

  getArchiveLatestEntry(archiveEntry) {
    const events = this.getArchiveEvents(archiveEntry);
    return events.length ? events[0] : null;
  },

  normalizeParcelRecord(parcel) {
    if (!parcel || typeof parcel !== "object") return parcel;
    const normalized = {
      ...parcel,
      location: this.normalizeLocation(parcel.location),
      sortOrder: typeof parcel.sortOrder === "number" ? parcel.sortOrder : 0,
      // توافق رجعي: حقول الطرود متعددة القطع بقيم افتراضية آمنة
      isMultiPiece: !!parcel.isMultiPiece,
      piecesCount: typeof parcel.piecesCount === "number" ? parcel.piecesCount : 1,
      subTrackings: Array.isArray(parcel.subTrackings) ? parcel.subTrackings : [],
      // null = غير معروف (طرود قديمة/يدوية)، true/false = محددة من PDF
      openingAllowed: typeof parcel.openingAllowed === "boolean"
        ? parcel.openingAllowed
        : null,
    };
    if (parcel.history && typeof parcel.history === "object") {
      if (Array.isArray(parcel.history)) {
        normalized.history = parcel.history.map((event) => this.normalizeArchiveEntry(event));
      } else {
        normalized.history = [this.normalizeArchiveEntry(parcel.history)];
      }
    }
    return normalized;
  },

  // تُعيد ترقيم sortOrder بحسب الترتيب الحالي الفعلي لمصفوفة this.parcels،
  // وتُعلّم كـ"معدَّل" فقط الطرود التي تغيّرت قيمتها فعلاً (لتقليل عدد الكتابات)
  reassignParcelSortOrder() {
    this.parcels.forEach((p, idx) => {
      if (p.sortOrder !== idx) {
        p.sortOrder = idx;
        this.markParcelDirty(p);
      }
    });
  },

  // تُعيد ترتيب this.parcels بحسب sortOrder (فرز مستقر: العناصر متساوية القيمة
  // تحافظ على ترتيبها النسبي الحالي، بحسب سلوك Array.prototype.sort القياسي)
  sortParcelsByOrder() {
    this.parcels.sort(
      (a, b) => (typeof a.sortOrder === "number" ? a.sortOrder : 0) -
                (typeof b.sortOrder === "number" ? b.sortOrder : 0)
    );
  },

  mergeIncomingParcel(localParcel, incoming) {
    const localTime = localParcel?._localUpdatedAt || 0;
    const incomingTime = incoming.updatedAt?.toMillis?.() || 0;
    if (incomingTime >= localTime) {
      return incoming.deleted ? null : this.normalizeParcelRecord(incoming);
    }
    return localParcel;
  },

  applyIncomingParcelChange(tracking, incomingData, changeType) {
    const idx = this.parcels.findIndex(p => (p.tracking || p.id) === tracking);
    const local = idx >= 0 ? this.parcels[idx] : null;
    const merged = this.mergeIncomingParcel(local, incomingData);
    if (merged === null) {
      if (idx >= 0) this.parcels.splice(idx, 1);
    } else if (idx >= 0) {
      this.parcels.splice(idx, 1, merged);
    } else {
      this.parcels.push(merged);
    }
    this.sortParcelsByOrder();
    this.debouncedSyncLocalStorage();
    if (merged === null) {
      this.pruneParcelArchiveCacheToActive().catch((error) => {
        console.error("تعذر تنظيف سجلات الطرد المحذوف من الذاكرة المحلية:", error);
      });
    } else {
      this.queueArchiveCacheWarmup([merged]);
    }
  },

  // تعقيم عميق لأي قيمة قبل الإرسال إلى Firestore:
  // يزيل undefined/NaN/Infinity/الدوال/الكائنات الدائرية التي يرفضها Firestore
  // (مثل multiPieceCode: undefined الناتجة من استيراد PDF) وتُسقط دفعة كاملة إذا بقي أي منها
  _firestoreSafeDeep(value, seen) {
    seen = seen || new WeakSet();
    if (value === null || value === undefined) return null;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'string' || typeof value === 'boolean') return value;
    if (value instanceof Date) return value;
    if (value && typeof value === 'object') {
      if (seen.has(value)) return null; // كائن دائري
      seen.add(value);
      if (Array.isArray(value)) {
        return value.map(v => this._firestoreSafeDeep(v, seen));
      }
      const out = {};
      Object.keys(value).forEach(k => {
        const v = value[k];
        if (typeof v === 'undefined' || typeof v === 'function') return; // إسقاط الحقول غير الداعمة
        out[k] = this._firestoreSafeDeep(v, seen);
      });
      return out;
    }
    return null; // وظائف/أنواع أخرى
  },

  // ===== رفع آمن مشترك: يستخدمه زر "مزامنة" اليدوي في الأرشيف =====
  // يرفع مجموعة سجلات على دفعات صغيرة (batchSize 25): يُعقَّم كل سجل فوراً،
  // ولو فشلت الدفعة كاملة يُعاد كل سجل منفرداً حتى لا يُسقط سجلٌ فاسد الباقي.
  // لا يكتب أي شيء في بيانات الحالة مباشرة — كل الاتصال عبر خيارين اختياريين:
  //   onProgress({ doneDelta, failedDelta, failedTracking })
  //   onStatus(text)
  // يُرجع { done, failed, failedTrackings }
  async pushRecordsProgressive(collection, candidates, { onProgress, onStatus } = {}) {
    const batchSize = 25;
    const total = candidates.length;
    let done = 0;
    let failed = 0;
    const failedTrackings = [];

    const uid = firestoreSync.getUid();
    if (!window.db || !uid || total === 0) return { done, failed, failedTrackings };

    const notifyProgress = (doneDelta, failedDelta, failedTracking) => {
      done += doneDelta;
      failed += failedDelta;
      if (typeof onProgress === 'function') {
        onProgress({ doneDelta, failedDelta, failedTracking });
      }
    };

    // مهلة تُتيح للمتصفح رسم إطار فعلي — Promise.resolve وحدها لا تكفي
    const uiTick = () => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));

    if (typeof onStatus === 'function') onStatus(`(0/${total})...`);
    await uiTick();

    for (let i = 0; i < total; i += batchSize) {
      const chunkCandidates = candidates.slice(i, i + batchSize);
      // تعقيم فوري لكل دفعة قبل بناء batch (يرفض Firestore الحقول undefined/NaN)
      const chunk = chunkCandidates.map(c => {
        const safe = this._firestoreSafeDeep(c.raw);
        safe.updatedAt = firebase.firestore.FieldValue.serverTimestamp();
        if (collection === 'parcels_v2') safe.deleted = false;
        if (collection === 'archive_v2') {
          Object.assign(safe, firestoreSync.getArchiveIndexFields(c.tracking, safe));
        }
        return { tracking: c.tracking, data: safe };
      });

      const commitChunk = (items) => {
        const batch = window.db.batch();
        items.forEach(r => {
          const ref = window.db.collection('users').doc(uid).collection(collection).doc(r.tracking);
          batch.set(ref, r.data, { merge: true });
        });
        return batch.commit();
      };

      try {
        await commitChunk(chunk);
        notifyProgress(chunk.length, 0);
      } catch (batchErr) {
        console.warn(`⚠ فشلت دفعة ${collection} — محاولة رفع كل سجل منفرداً:`, batchErr && batchErr.message);
        for (const r of chunk) {
          try {
            await commitChunk([r]);
            notifyProgress(1, 0);
          } catch (itemErr) {
            notifyProgress(0, 1, r.tracking);
            failedTrackings.push(r.tracking);
            console.error(`فشل رفع ${collection}/${r.tracking}:`, itemErr);
          }
          // المسار الفردي هو الأبطأ — نحدّث الواجهة لكل سجل
          if (typeof onStatus === 'function') onStatus(`(${done + failed}/${total})...`);
          await uiTick();
        }
      }

      if (typeof onStatus === 'function') onStatus(`(${done + failed}/${total})...`);
      await uiTick();
    }

    return { done, failed, failedTrackings };
  },

  async migrateToV2Structure({ skipReload = false, legacyArchive = null } = {}) {
    if (localStorage.getItem('swipex_v2_migrated') === 'true') return;
    if (!firestoreSync.isAvailable()) return;
    try {
      const uid = firestoreSync.getUid();

      // تحقق: هل جهاز آخر بدأ العمل بـ V2 مسبقًا؟
      const root = window.db.collection('users').doc(uid);
      const [existingParcels, existingArchive] = await Promise.all([
        root.collection('parcels_v2').limit(1).get(),
        root.collection('archive_v2').limit(1).get(),
      ]);
      if (!existingParcels.empty && !existingArchive.empty) {
        localStorage.setItem('swipex_v2_migrated', 'true');
        console.log('✓ تم تخطي الهجرة — بيانات V2 موجودة مسبقًا من جهاز آخر');
        return;
      }
      if (!legacyArchive && existingArchive.empty) {
        legacyArchive = await firestoreSync.loadArchive();
      }

      // ضمان تحميل البيانات المدمجة (محلي + سحابي) قبل القراءة
      // (يُتخطى عند الاستدعاء من داخل _doLoadFromCloud لمنع التكرار/التكرار الذاتي)
      if (!skipReload) {
        await this.loadFromCloud();
      }

      // المصدر: الطرود النشطة محلياً، والأرشيف القديم الممرر للترحيل فقط.
      const localParcels = this.parcels;

      if (existingParcels.empty && Array.isArray(localParcels) && localParcels.length) {
        for (let i = 0; i < localParcels.length; i += 450) {
          const batch = window.db.batch();
          localParcels.slice(i, i + 450).forEach(p => {
            const tracking = (p.tracking || p.id || '').trim();
            if (!tracking) return;
            const ref = window.db.collection('users').doc(uid).collection('parcels_v2').doc(tracking);
            batch.set(ref, { ...p, updatedAt: firebase.firestore.FieldValue.serverTimestamp(), deleted: false }, { merge: true });
          });
          await batch.commit();
        }
      }

      if (legacyArchive && typeof legacyArchive === 'object') {
        const entries = Object.entries(legacyArchive);
        for (let i = 0; i < entries.length; i += 30) {
          const chunk = entries.slice(i, i + 30);
          const cloudItems = await firestoreSync.loadArchiveEntriesForTrackings(chunk.map(([tracking]) => tracking));
          const localMap = Object.fromEntries(chunk);
          const cloudMap = Object.fromEntries(cloudItems.map((item) => [item.tracking, item]));
          const merged = this.mergeArchiveEntries(localMap, cloudMap);
          const payload = Object.entries(merged).map(([tracking, entry]) => ({ tracking, entry }));
          if (!(await firestoreSync.writeArchiveEntries(payload))) {
            throw new Error('تعذر ترحيل الأرشيف القديم إلى البنية الجديدة');
          }
        }
      }

      localStorage.setItem('swipex_v2_migrated', 'true');
      console.log('✓ اكتملت هجرة البيانات إلى البنية V2 (من الحالة المدموجة محلي+سحابي)');

      // تسجيل أن هذا الجهاز أصبح متزامنًا بالكامل اعتبارًا من الآن
      // حتى ينتقل في المرة القادمة مباشرة إلى سحب الفروقات بدل تحميل كامل
      await firestoreSync.updateSyncMeta();
    } catch (e) {
      console.error('❌ فشلت هجرة V2:', e);
    }
  },

    // تنظيف سلسلة رقم الهاتف وإعادتها في صيغة محلية: 0xx... (10 أرقام)
  cleanPhoneNumberString(raw) {
    if (!raw) return '';
    let digits = String(raw).replace(/\D+/g, '');

    // إزالة بادئات الصفر الدولي مثل 00 أو + (قد تكون قد حُذفت بعملية الإزالة أعلاه)
    // التعامل مع رمز الدولة 213 (الجزائر)
    if (/^0+/.test(digits)) {
      // إزالة بداية متعددة من الأصفار التي قد تم إدخالها عن طريق الخطأ
      digits = digits.replace(/^0+/, '');
    }

    if (digits.startsWith('213')) {
      digits = '0' + digits.slice(3);
    }

    // إذا كان المستخدم لصق رقم محلي بدون صفر (9 أرقام)، أضف الصفر
    if (/^[567]\d{8}$/.test(digits)) {
      digits = '0' + digits;
    }

    // إذا كان لدينا سلسلة أطول، حاول اقتطاع آخر 10 أرقام
    if (digits.length > 10) {
      const last10 = digits.slice(-10);
      if (/^0[567]\d{8}$/.test(last10)) digits = last10;
    }

    // تحقق من النمط المطلوب: يبدأ بـ0 ثم 5/6/7 ويحتوي على 10 أرقام
    if (!/^0[567]\d{8}$/.test(digits)) {
      return '';
    }
    return digits;
  },

  // تنظيف حقل رقم هاتف في نموذج التعديل (مثال: 'phone' أو 'phone2')
  cleanPhoneModel(fieldName) {
    if (!this.editParcel || !fieldName) return;
    const raw = this.editParcel[fieldName] || '';
    const cleaned = this.cleanPhoneNumberString(raw);
    if (cleaned) {
      this.editParcel[fieldName] = cleaned;
      this.showToast(this.t('msg.phone_cleaned'), 'success');
    } else {
      this.showToast(this.t('msg.phone_format_failed'), 'error');
    }
  },

  hasParcelLocation(target) {
    const location = this.normalizeLocation(target?.location || target);
    return !!(
      location.label ||
      location.address ||
      location.mapsUrl ||
      (location.lat !== null && location.lng !== null)
    );
  },

  canOpenParcelLocation(target) {
    const location = this.normalizeLocation(target?.location || target);
    return !!location.mapsUrl;
  },

  getLocationDisplay(target) {
    const location = this.normalizeLocation(target?.location || target);
    return location.label || location.address || location.mapsUrl || this.t("msg.no_link");
  },

  getLocationMeta(target) {
    const location = this.normalizeLocation(target?.location || target);
    if (location.lat !== null && location.lng !== null) {
      return `${location.lat}, ${location.lng}`;
    }
    return location.address || "";
  },

  getLocationSearchText(target) {
    const location = this.normalizeLocation(target?.location || target);
    return [location.label, location.address, location.mapsUrl]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
  },

  // نص البحث داخل الأرقام الفرعية للطرد متعدد القطع (مع PINs)
  getSubTrackingSearchText(parcel) {
    if (!parcel || !Array.isArray(parcel.subTrackings)) return "";
    return parcel.subTrackings
      .map((s) => `${s.tracking || ""} ${s.pin || ""}`)
      .join(" ")
      .toLowerCase();
  },

  async saveParcelCurrentLocation(parcel) {
    if (!parcel) return;

    if (!navigator.geolocation) {
      this.showToast(this.t("msg.location_unsupported"), "error");
      return;
    }

    const getPosition = () =>
      new Promise((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(
          resolve,
          reject,
          {
            enableHighAccuracy: true,
            timeout: 15000,
            maximumAge: 30000,
          },
        );
      });

    let position;
    try {
      position = await getPosition();
    } catch (error) {
      let message = this.t("msg.location_fetch_failed");
      if (error && error.code === 1) {
        message = this.t("msg.location_permission_denied");
      } else if (error && error.code === 2) {
        message = this.t("msg.location_gps_failed");
      } else if (error && error.code === 3) {
        message = this.t("msg.location_timeout");
      }
      this.showToast(message, "error", 5000);
      return;
    }

    try {
      const { latitude, longitude } = position.coords;
      parcel.location = this.normalizeLocation({
        lat: latitude,
        lng: longitude,
        address: "",
        label: this.t("msg.location_label_current"),
        source: "device",
        updatedAt: new Date().toISOString(),
      });
      this.markParcelDirty(parcel);
      this.saveData();
      this.showToast(this.t("msg.location_saved_current"), "success");
    } catch (error) {
      console.error("فشل حفظ الموقع:", error);
      this.showToast(this.t("msg.save_failed"), "error");
    }
  },

  openParcelLocationPicker(parcel) {
    if (!parcel) return;
    this.locationPickerParcel = parcel;
    this.locationPickerLat = this.normalizeLocation(parcel.location).lat;
    this.locationPickerLng = this.normalizeLocation(parcel.location).lng;
    this.showLocationPickerModal = true;
    this.$nextTick(() => {
      setTimeout(() => this.initLocationPickerMap(), 50);
    });
  },

  initLocationPickerMap() {
    if (typeof L === 'undefined') {
      this.showToast(this.t('msg.map_lib_failed'), 'error');
      return;
    }

    const mapElement = document.getElementById('location-picker-map');
    if (!mapElement) return;

    if (this.locationPickerMap) {
      this.locationPickerMap.remove();
      this.locationPickerMap = null;
    }

    let center = { lat: 36.7538, lng: 3.0588 };
    if (this.locationPickerLat !== null && this.locationPickerLng !== null) {
      center = { lat: this.locationPickerLat, lng: this.locationPickerLng };
    } else if (this.locationPickerParcel && this.locationPickerParcel.location) {
      const normalized = this.normalizeLocation(this.locationPickerParcel.location);
      if (normalized.lat !== null && normalized.lng !== null) {
        center = { lat: normalized.lat, lng: normalized.lng };
        this.locationPickerLat = normalized.lat;
        this.locationPickerLng = normalized.lng;
      }
    }

    this.locationPickerMap = L.map(mapElement, {
      center,
      zoom: 14,
      zoomControl: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(this.locationPickerMap);

    this.locationPickerMap.on('moveend', () => {
      const centerLatLng = this.locationPickerMap.getCenter();
      this.locationPickerLat = Number(centerLatLng.lat.toFixed(6));
      this.locationPickerLng = Number(centerLatLng.lng.toFixed(6));
    });

    this.locationPickerMap.invalidateSize();
    this.locationPickerMap.setView(center);
  },

  async centerLocationPickerToDeviceLocation() {
    if (!navigator.geolocation) {
      this.showToast(this.t('msg.location_unsupported'), 'error');
      return;
    }

    const getPosition = () =>
      new Promise((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(
          resolve,
          reject,
          {
            enableHighAccuracy: true,
            timeout: 15000,
            maximumAge: 30000,
          },
        );
      });

    let position;
    try {
      position = await getPosition();
    } catch (error) {
      let message = this.t('msg.location_fetch_failed');
      if (error && error.code === 1) {
        message = this.t('msg.location_permission_denied');
      } else if (error && error.code === 2) {
        message = this.t('msg.location_gps_failed');
      } else if (error && error.code === 3) {
        message = this.t('msg.location_timeout');
      }
      this.showToast(message, 'error', 5000);
      return;
    }

    try {
      const { latitude, longitude } = position.coords;
      this.locationPickerLat = Number(latitude.toFixed(6));
      this.locationPickerLng = Number(longitude.toFixed(6));
      if (this.locationPickerMap) {
        this.locationPickerMap.setView([latitude, longitude], this.locationPickerMap.getZoom() || 14);
      }
      this.showToast(this.t('msg.location_moved'), 'success');
    } catch (error) {
      console.error("فشل نقل خريطة الموقع:", error);
      this.showToast(this.t('msg.location_invalid'), 'error');
    }
  },

  selectParcelLocationFromMap() {
    if (!this.locationPickerParcel) return;
    if (this.locationPickerLat === null || this.locationPickerLng === null) {
      this.showToast(this.t('msg.location_invalid'), 'error');
      return;
    }

    this.locationPickerParcel.location = this.normalizeLocation({
      lat: this.locationPickerLat,
      lng: this.locationPickerLng,
      label: this.t('msg.location_label_map'),
      address: '',
      source: 'map',
      updatedAt: new Date().toISOString(),
    });
    this.markParcelDirty(this.locationPickerParcel);
    this.saveData();
    this.showToast(this.t('msg.location_saved_map'), 'success');
    this.closeLocationPicker();
  },

  closeLocationPicker() {
    this.showLocationPickerModal = false;
    this.locationPickerParcel = null;
    this.locationPickerLat = null;
    this.locationPickerLng = null;
    if (this.locationPickerMap) {
      this.locationPickerMap.remove();
      this.locationPickerMap = null;
    }
  },

  clearParcelLocation(parcel) {
    if (!parcel) return;
    parcel.location = this.createEmptyLocation();
    this.markParcelDirty(parcel);
    this.saveData();
  },

  // تحليل إحداثيات ملصوقة يدوياً: "lat, lng" (تقبل مسافات/أقواس/فاصلة منقوطة)
  parseManualCoordinates(text) {
    if (!text) return null;
    const cleaned = String(text).trim().replace(/[()\[\]]/g, " ").replace(/;/g, ",");
    const parts = cleaned.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
    if (parts.length !== 2) return null;
    const lat = Number(parts[0]);
    const lng = Number(parts[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
    return { lat, lng };
  },

  openManualLocationModal(parcel) {
    if (!parcel) return;
    this.manualLocationParcelId = parcel.id;
    const loc = this.normalizeLocation(parcel.location);
    this.manualLocationText =
      loc.lat !== null && loc.lng !== null ? `${loc.lat}, ${loc.lng}` : "";
    this.showManualLocationModal = true;
    this.$nextTick(() => {
      const el = document.getElementById("manual-location-input");
      if (el) el.focus();
    });
  },

  closeManualLocationModal() {
    this.showManualLocationModal = false;
    this.manualLocationParcelId = null;
    this.manualLocationText = "";
  },

  saveManualLocation() {
    const parcel = (this.parcels || []).find((p) => p.id === this.manualLocationParcelId);
    if (!parcel) {
      this.closeManualLocationModal();
      return;
    }
    const coords = this.parseManualCoordinates(this.manualLocationText);
    if (!coords) {
      this.showToast(this.t("msg.location_invalid_manual"), "error");
      return;
    }
    const live = this._liveParcel(parcel) || parcel;
    live.location = this.normalizeLocation({
      lat: coords.lat,
      lng: coords.lng,
      label: this.t("msg.location_label_manual"),
      address: "",
      source: "manual",
      updatedAt: new Date().toISOString(),
    });
    this.markParcelDirty(live);
    this.saveData();
    this.showToast(this.t("msg.location_saved_manual"), "success");
    this.closeManualLocationModal();
  },

  openParcelLocation(target) {
    const location = this.normalizeLocation(target?.location || target);
    if (!this.hasParcelLocation(location) || !location.mapsUrl) {
      this.showToast(this.t("msg.location_missing"), "info");
      return;
    }
    window.open(location.mapsUrl, "_blank");
  },

  // حفظ مؤجّل: يُجّل الكتابة الثقيلة (JSON.stringify للطرود والأرشيف +
  // دفع Firestore) بعد إعادة الترتيب بالسحب، حتى تعود الواجهة مستجيبة
  // فوراً بعد الإفلات بدل أن تتجمّد في نفس اللحظة.
  // التجميع: سحبات متتالية تؤجّل الحفظ حتى تهدأ (حفظ واحد بدل عدة حفظات)،
  // ثم يُنفَّذ في فترة خاملة عبر requestIdleCallback عند توفره.
  // يُفرَّغ فوراً عبر flushDeferredSave قبل أي عملية تُنهي الصفحة.
  _deferredSaveTimer: null,
  _deferredSaveIdleId: null,
  _deferredSavePending: false,
  saveDataDeferred(delay = 350) {
    this._deferredSavePending = true;
    this._clearDeferredSaveTimers();
    this._deferredSaveTimer = setTimeout(() => {
      this._deferredSaveTimer = null;
      if (typeof window.requestIdleCallback === "function") {
        this._deferredSaveIdleId = window.requestIdleCallback(
          () => {
            this._deferredSaveIdleId = null;
            this.flushDeferredSave();
          },
          { timeout: 3000 },
        );
      } else {
        this.flushDeferredSave();
      }
    }, delay);
  },
  _clearDeferredSaveTimers() {
    if (this._deferredSaveTimer) {
      clearTimeout(this._deferredSaveTimer);
      this._deferredSaveTimer = null;
    }
    if (this._deferredSaveIdleId !== null && this._deferredSaveIdleId !== undefined) {
      if (typeof window.cancelIdleCallback === "function") {
        window.cancelIdleCallback(this._deferredSaveIdleId);
      }
      this._deferredSaveIdleId = null;
    }
  },
  flushDeferredSave() {
    this._clearDeferredSaveTimers();
    if (!this._deferredSavePending) return;
    this._deferredSavePending = false;
    this.saveData({ lightweight: true });
  },

  // حفظ مؤجّل للإعدادات (يُستخدم بعد سحب ترتيب التمييزات)
  saveSettingsDeferred(delay = 350) {
    this._settingsRevision = (this._settingsRevision || 0) + 1;
    this._settingsDirty = true;
    this.saveDataDeferred(delay);
  },

  // options.lightweight: تخطّي كتابة المهام غير المعدّلة.
  // options.deferLocal: بدء طلب Firestore قبل تسلسل نسخة localStorage الكبيرة.
  saveData(options) {
    const lightweight = !!(options && options.lightweight);
    const persistLocally = () => this.persistLocalSnapshot();
    let savePromise = null;
    let savePayload = null;
    let settingsRevision = null;

    // ابدأ المزامنة أولاً؛ localStorage يتضمن قوائم قديمة وكبيرة من الطرود.
    if (firestoreSync.isAvailable()) {
      let pushedDirty = false;

      // دفع الطرود المعدّلة عبر البنية V2 (سجل منفصل لكل طرد)
      if (this._dirtyParcels && this._dirtyParcels.size) {
        pushedDirty = true;
        firestoreSync.pushDirtyParcels(this._dirtyParcels, t => this.parcels.find(p => (p.tracking || '').trim() === t) || null);
      }

      savePayload = {};
      // المهام لا تتغير عند حفظ إعدادات الواجهة.
      if (!lightweight) savePayload.tasks = this.tasks;
      // الإعدادات تُرسَل فقط إن تغيّرت فعلاً منذ آخر إرسال ناجح، وبعد اكتمال أول تحميل للجلسة
      if (this._settingsDirty && firestoreSync._initialLoadDone) {
        settingsRevision = this._settingsRevision;
        savePayload.settingsKeys = [...new Set([...this.collectChangedSettingsKeys(), "_sessionDate"])];
        savePayload.settings = JSON.parse(
          JSON.stringify({ ...this.settings, _sessionDate: this.sessionDate }),
        );
      }

      if (Object.keys(savePayload).length > 0) {
        this.syncStatus = "syncing";
        savePromise = firestoreSync.saveAll(savePayload);
      } else if (!pushedDirty) {
        this.syncStatus = "synced";
      }
    }

    if (options && options.deferLocal) {
      Promise.resolve().then(persistLocally).catch((error) => {
        console.error("❌ تعذر حفظ البيانات محلياً:", error);
        this.syncStatus = "error";
      });
    } else {
      persistLocally();
    }

    if (savePromise) {
      savePromise
        .then((ok) => {
          this.syncStatus = ok ? "synced" : "error";
          if (ok && savePayload.settings) {
            const currentSettings = JSON.stringify({ ...this.settings, _sessionDate: this.sessionDate });
            const savedSettings = JSON.stringify(savePayload.settings);
            this._settingsDirty = settingsRevision !== this._settingsRevision || currentSettings !== savedSettings;
            if (!this._settingsDirty) {
              this._settingsSnapshot = JSON.stringify(this.settings);
              this._settingsChangedKeys = [];
            }
          }
          console.log(
            ok ? "✓ " + this.t("msg.saved_to_firestore") : "❌ " + this.t("msg.save_failed"),
          );
        })
        .catch((e) => {
          console.error("❌ خطأ في حفظ Firestore:", e);
          this.syncStatus = "error";
        });
    }
  },

  persistLocalSnapshot() {
    const snapshot = {
      parcels: this.parcels,
      settings: this.settings,
      settingsUpdatedAt: this._settingsLocalUpdatedAt || null,
      sessionDate: this.sessionDate,
      lastUpdate: new Date().toISOString(),
    };
    if (this._archivePersistenceBlocked && legacyArchiveFallback) {
      snapshot.archive = legacyArchiveFallback;
    }
    localStorage.setItem(LOCAL_DATA_KEY, JSON.stringify(snapshot));
  },

  async separateLegacyArchiveSnapshot(data, rawSnapshot) {
    if (!data || !Object.prototype.hasOwnProperty.call(data, "archive")) return true;
    const activeSnapshot = { ...data };
    const legacyArchive = activeSnapshot.archive || {};
    delete activeSnapshot.archive;
    const existingArchive = localStorage.getItem(LOCAL_ARCHIVE_KEY);
    try {
      if (existingArchive !== null) {
        if (legacyArchive && Object.keys(legacyArchive).length) {
          const entries = Object.entries(legacyArchive).map(([tracking, entry]) => {
            const events = this.getRawArchiveEvents(entry);
            return {
              tracking,
              entry: { events, latest: entry && entry.latest ? entry.latest : events[0] },
              archiveSortAt: events.length
                ? new Date(events[0].lastUpdate || events[0].statusUpdatedAt || 0).getTime() || 0
                : 0,
            };
          });
          await writeArchiveOutboxEntries(entries);
        }
      } else {
        localStorage.setItem(LOCAL_DATA_KEY, JSON.stringify(activeSnapshot));
        localStorage.setItem(LOCAL_ARCHIVE_KEY, JSON.stringify(legacyArchive));
      }
      localStorage.setItem(LOCAL_DATA_KEY, JSON.stringify(activeSnapshot));
      return true;
    } catch (error) {
      try {
        if (legacyArchive && Object.keys(legacyArchive).length) {
          const entries = Object.entries(legacyArchive).map(([tracking, entry]) => {
            const events = this.getRawArchiveEvents(entry);
            return {
              tracking,
              entry: {
                events,
                latest: entry && entry.latest ? entry.latest : events[0],
              },
              archiveSortAt: events.length
                ? new Date(events[0].lastUpdate || events[0].statusUpdatedAt || 0).getTime() || 0
                : 0,
            };
          });
          await writeArchiveOutboxEntries(entries);
          localStorage.setItem(LOCAL_DATA_KEY, JSON.stringify(activeSnapshot));
          return true;
        }
        localStorage.setItem(LOCAL_DATA_KEY, rawSnapshot);
      } catch (restoreError) {
        console.error("تعذر حفظ أو استعادة الأرشيف القديم:", restoreError);
        throw restoreError;
      }
      console.error("تعذر نقل الأرشيف القديم إلى التخزين المنفصل:", error);
      throw error;
    }
  },

  async queueArchiveEntries(entries) {
    if (!entries.length) return;
    await writeArchiveOutboxEntries(entries);
    const pending = await readArchiveOutboxPage(null, 30);
    this.archivePendingEvents = pending.records;
  },

  async loadArchiveCandidatesForParcels(parcels, { includeCloudPhone = true, requireCloud = false } = {}) {
    await this.migrateLegacyLocalArchiveToOutbox();
    const trackings = Array.from(new Set(parcels.map((parcel) => (parcel.tracking || "").trim()).filter(Boolean)));
    const trackingSet = new Set(trackings);
    const phones = Array.from(new Set(parcels.flatMap((parcel) => [parcel.phone, parcel.phone2]).filter(Boolean).map(String)));
    const phoneSet = new Set(phones);

    const [pendingByTracking, pendingByPhone, cachedRecords] = await Promise.all([
      readArchiveOutboxEntries(trackings),
      readArchiveOutboxByPhones(phones),
      readParcelArchiveCache((record) =>
        (record.owners || []).some((owner) => trackingSet.has(owner)) ||
        (record.phones || []).some((phone) => phoneSet.has(String(phone))),
      ),
    ]);

    const cloudByTracking = navigator.onLine && firestoreSync.isAvailable()
      ? await firestoreSync.loadArchiveEntriesForTrackings(trackings)
      : [];
    let cloudByPhone = [];
    if (includeCloudPhone && phones.length && navigator.onLine && firestoreSync.isAvailable()) {
      try {
        cloudByPhone = await firestoreSync.findArchivesByPhone(phones);
      } catch (error) {
        console.error("تعذر تحميل سجلات العملاء المرتبطة من السحابة:", error);
        this.showToast(this.t("customer_history.cache_refresh_failed"), "warning");
        if (requireCloud) throw error;
      }
    }

    const archiveMaps = [
      this.getLegacyLocalArchiveEntries(trackings),
      Object.fromEntries(pendingByTracking.map((record) => [record.tracking, record.entry])),
      Object.fromEntries(pendingByPhone.map((record) => [record.tracking, record.entry])),
      Object.fromEntries(cachedRecords.map((record) => [record.tracking, record.entry])),
      Object.fromEntries(cloudByTracking.map((record) => [record.tracking, record])),
      Object.fromEntries(cloudByPhone.map((record) => [record.tracking, record])),
    ];
    return archiveMaps.reduce((merged, current) => this.mergeArchiveEntries(merged, current), {});
  },

  async cacheArchiveHistoryForParcels(
    parcels,
    archiveCandidates,
    { includeCloudPhone = true, replaceOwnerLinks = false } = {},
  ) {
    const validParcels = parcels.filter((parcel) => (parcel.tracking || "").trim());
    if (!validParcels.length) return;
    let candidates = archiveCandidates || await this.loadArchiveCandidatesForParcels(validParcels);
    if (archiveCandidates && includeCloudPhone) {
      const phones = Array.from(new Set(validParcels.flatMap((parcel) => [parcel.phone, parcel.phone2]).filter(Boolean).map(String)));
      if (phones.length && navigator.onLine && firestoreSync.isAvailable()) {
        try {
          const cloudByPhone = await firestoreSync.findArchivesByPhone(phones);
          candidates = this.mergeArchiveEntries(
            candidates,
            Object.fromEntries(cloudByPhone.map((record) => [record.tracking, record])),
          );
        } catch (error) {
          console.error("تعذر تحميل سجلات العملاء المرتبطة من السحابة:", error);
          this.showToast(this.t("customer_history.cache_refresh_failed"), "warning");
        }
      }
    }
    const candidatesByTracking = new Map();
    const candidatesByPhone = new Map();
    Object.entries(candidates).forEach(([tracking, entry]) => {
      const events = this.getArchiveEvents(entry);
      if (!events.length) return;
      const candidate = { tracking, entry: { events, latest: events[0] } };
      candidatesByTracking.set(tracking, candidate);
      [events[0].phone, events[0].phone2].filter(Boolean).forEach((phone) => {
        const key = String(phone);
        if (!candidatesByPhone.has(key)) candidatesByPhone.set(key, []);
        candidatesByPhone.get(key).push(candidate);
      });
    });

    const linkedEntries = new Map();
    const linkToOwner = (candidate, owner) => {
      const cached = linkedEntries.get(candidate.tracking) || {
        tracking: candidate.tracking,
        entry: candidate.entry,
        owners: [],
      };
      if (!cached.owners.includes(owner)) cached.owners.push(owner);
      linkedEntries.set(candidate.tracking, cached);
    };

    validParcels.forEach((parcel) => {
      const owner = parcel.tracking.trim();
      const ownHistory = candidatesByTracking.get(owner);
      if (ownHistory) linkToOwner(ownHistory, owner);
      const relatedTrackings = new Set();
      [parcel.phone, parcel.phone2].filter(Boolean).forEach((phone) => {
        (candidatesByPhone.get(String(phone)) || []).forEach((candidate) => {
          if (candidate.tracking !== owner) relatedTrackings.add(candidate.tracking);
        });
      });
      relatedTrackings.forEach((tracking) => linkToOwner(candidatesByTracking.get(tracking), owner));
    });

    if (replaceOwnerLinks) {
      await replaceParcelArchiveCacheOwnerLinks(
        Array.from(linkedEntries.values()),
        validParcels.map((parcel) => parcel.tracking.trim()),
      );
    } else if (linkedEntries.size) {
      await writeParcelArchiveCacheEntries(Array.from(linkedEntries.values()));
    }
    await this.refreshParcelArchiveIndicators();
  },

  getParcelArchivePhoneSignature(parcel) {
    return Array.from(new Set([parcel.phone, parcel.phone2]
      .filter(Boolean)
      .map((phone) => String(phone).replace(/\D/g, ""))
      .filter(Boolean)))
      .sort()
      .join("|");
  },

  async ensureLocalArchiveForParcels(parcels) {
    if (!navigator.onLine || !firestoreSync.isAvailable()) return false;
    const validParcels = (parcels || []).filter((parcel) => (parcel.tracking || "").trim());
    if (!validParcels.length) return false;
    const trackings = validParcels.map((parcel) => parcel.tracking.trim());
    const existingCoverage = new Map(
      (await readParcelArchiveCoverage(trackings)).map((record) => [record.tracking, record.phoneSignature]),
    );
    const missing = validParcels.filter((parcel) =>
      existingCoverage.get(parcel.tracking.trim()) !== this.getParcelArchivePhoneSignature(parcel),
    );
    if (!missing.length) return false;

    const candidates = await this.loadArchiveCandidatesForParcels(missing, {
      includeCloudPhone: true,
      requireCloud: true,
    });
    await this.cacheArchiveHistoryForParcels(missing, candidates, {
      includeCloudPhone: false,
      replaceOwnerLinks: true,
    });
    await writeParcelArchiveCoverage(missing.map((parcel) => ({
      tracking: parcel.tracking.trim(),
      phoneSignature: this.getParcelArchivePhoneSignature(parcel),
    })));
    return true;
  },

  queueArchiveCacheWarmup(parcels) {
    const queued = new Map(this._archiveCacheWarmQueue || []);
    (parcels || []).forEach((parcel) => {
      const tracking = (parcel && parcel.tracking || "").trim();
      if (tracking) queued.set(tracking, parcel);
    });
    this._archiveCacheWarmQueue = queued;
    clearTimeout(this._archiveCacheWarmTimer);
    this._archiveCacheWarmTimer = setTimeout(async () => {
      const pending = Array.from(this._archiveCacheWarmQueue.values());
      this._archiveCacheWarmQueue = new Map();
      try {
        if (navigator.onLine && firestoreSync.isAvailable()) {
          await this.ensureLocalArchiveForParcels(pending);
        } else {
          const candidates = await this.loadArchiveCandidatesForParcels(pending, {
            includeCloudPhone: false,
          });
          await this.cacheArchiveHistoryForParcels(pending, candidates, {
            includeCloudPhone: false,
            replaceOwnerLinks: true,
          });
        }
      } catch (error) {
        console.error("تعذر تحميل سجلات الأرشيف المرتبطة بالطرود النشطة:", error);
      }
    }, 500);
  },

  async refreshParcelArchiveIndicators() {
    const parcels = this.parcels || [];
    const ownerTrackings = new Set(parcels.map((parcel) => (parcel.tracking || "").trim()).filter(Boolean));
    const records = await readParcelArchiveCache((record) =>
      (record.owners || []).some((owner) => ownerTrackings.has(owner)),
    );
    const recordsByOwner = new Map();
    records.forEach((record) => {
      (record.owners || []).forEach((owner) => {
        if (!ownerTrackings.has(owner)) return;
        if (!recordsByOwner.has(owner)) recordsByOwner.set(owner, []);
        recordsByOwner.get(owner).push(record);
      });
    });
    const indicators = {};
    parcels.forEach((parcel) => {
      const tracking = (parcel.tracking || "").trim();
      if (!tracking) return;
      const linked = recordsByOwner.get(tracking) || [];
      const customerTrackings = new Set(linked
        .filter((record) => record.tracking !== tracking)
        .map((record) => record.tracking));
      const ownRecord = linked.find((record) => record.tracking === tracking);
      const ownEvents = ownRecord ? this.getArchiveEvents(ownRecord.entry) : [];
      const parcelEvents = Array.isArray(parcel.history) ? parcel.history : [];
      indicators[tracking] = {
        customerCount: customerTrackings.size,
        historyCount: Math.max(ownEvents.length, parcelEvents.length),
      };
    });
    this.archiveIndicators = indicators;
  },

  async pruneParcelArchiveCacheToActive() {
    await pruneParcelArchiveCache(
      (this.parcels || []).map((parcel) => (parcel.tracking || "").trim()).filter(Boolean),
    );
    await this.refreshParcelArchiveIndicators();
  },

  getLegacyLocalArchiveEntries(trackings) {
    const raw = localStorage.getItem(LOCAL_ARCHIVE_KEY);
    if (!raw) return {};
    const archive = JSON.parse(raw);
    return Object.fromEntries(trackings.filter((tracking) => archive[tracking]).map((tracking) => [tracking, archive[tracking]]));
  },

  async syncPendingArchiveOutbox() {
    if (
      this._archiveOutboxSyncPromise ||
      !this.settings.archiveSyncEnabled ||
      !navigator.onLine ||
      !firestoreSync.isAvailable()
    ) return this._archiveOutboxSyncPromise || false;

    this._archiveOutboxSyncPromise = (async () => {
      let totalSynced = 0;
      for (;;) {
        const pending = await readArchiveOutboxBatch(30);
        if (!pending.length) break;
        const trackings = pending.map((record) => record.tracking);
        const cloudItems = await firestoreSync.loadArchiveEntriesForTrackings(trackings);
        const cloudMap = Object.fromEntries(cloudItems.map((item) => [item.tracking, item]));
        const localMap = Object.fromEntries(pending.map((record) => [record.tracking, record.entry]));
        const merged = this.mergeArchiveEntries(localMap, cloudMap);
        const entries = Object.entries(merged).map(([tracking, entry]) => ({ tracking, entry }));
        const saved = await firestoreSync.writeArchiveEntries(entries);
        if (!saved) {
          console.error("تعذر رفع الأرشيف المعلّق؛ سيبقى محفوظاً محلياً لإعادة المحاولة");
          break;
        }
        await deleteArchiveOutboxEntries(trackings);
        totalSynced += trackings.length;
      }
      const pending = await readArchiveOutboxPage(null, 30);
      this.archivePendingEvents = pending.records;
      return totalSynced;
    })().catch((error) => {
      console.error("تعذر مزامنة الأرشيف المعلّق:", error);
      return false;
    }).finally(() => {
      this._archiveOutboxSyncPromise = null;
    });
    return this._archiveOutboxSyncPromise;
  },

  getArchivePageItem(tracking, entry) {
    const latest = firestoreSync.getArchiveLatest(entry) || entry || {};
    const events = this.getRawArchiveEvents(entry);
    const sortAt = Number(entry && entry.archiveSortAt) ||
      new Date(latest.lastUpdate || latest.statusUpdatedAt || 0).getTime() || 0;
    return {
      ...latest,
      tracking,
      events,
      searchPrefixes: firestoreSync.getArchiveSearchPrefixes(tracking, entry),
      searchTrigrams: firestoreSync.getArchiveSearchTrigrams(tracking, entry),
      archiveSortAt: sortAt,
    };
  },

  compareArchivePageItems(left, right) {
    return firestoreSync.compareArchiveItems(left, right);
  },

  mergeArchivePageItems(left, right) {
    const tracking = left.tracking;
    const merged = this.mergeArchiveEntries(
      { [tracking]: left },
      { [tracking]: right },
    )[tracking];
    return this.getArchivePageItem(tracking, merged || left);
  },

  async refillArchivePageBuffer(source, requestId) {
    const canLoadCloudArchive = navigator.onLine && firestoreSync.isAvailable();
    if (requestId !== this.archiveRequestId) return;
    if (source === "outbox") {
      if (!this._archiveOutboxHasMore) return;
      const page = await readArchiveOutboxPage(this._archiveOutboxCursor, 30);
      if (requestId !== this.archiveRequestId) return;
      this._archiveOutboxCursor = page.cursor;
      this._archiveOutboxHasMore = page.hasMore;
      this._archiveOutboxBuffer.push(...page.records.map((record) =>
        this.getArchivePageItem(record.tracking, record.entry),
      ));
      return;
    }
    if (!canLoadCloudArchive || !this._archiveCloudHasMore) {
      this._archiveCloudHasMore = false;
      return;
    }
    const page = await firestoreSync.loadArchivePage({
      pageSize: 30,
      cursor: this._archiveCloudCursor,
      search: this.archiveSearch,
    });
    if (requestId !== this.archiveRequestId) return;
    this._archiveCloudCursor = page.cursor;
    this._archiveCloudHasMore = page.hasMore;
    this.archiveIndexMeta = page.index;
    this._archiveCloudBuffer.push(...page.items.map((entry) =>
      this.getArchivePageItem(entry.tracking, entry),
    ));
  },

  startArchiveSearchIndexMigration() {
    if (
      this._archiveSearchIndexPromise ||
      !navigator.onLine ||
      !firestoreSync.isAvailable() ||
      !String(this.archiveSearch || '').trim()
    ) return;
    const terms = firestoreSync.normalizeArchiveSearchText(this.archiveSearch).split(/\s+/);
    if (!terms.some((term) => Array.from(term).length >= 3)) return;
    if (this.archiveIndexMeta && this.archiveIndexMeta.searchIndexReady) return;

    this.archiveSearchIndexError = "";
    this._archiveSearchIndexPromise = (async () => {
      try {
        while (
          navigator.onLine &&
          firestoreSync.isAvailable() &&
          this.appPage === "archive" &&
          this.archiveSearchNeedsIndex
        ) {
          const progress = await firestoreSync.backfillArchiveSearchIndexBatch(50);
          this.archiveIndexMeta = {
            ...(this.archiveIndexMeta || {}),
            searchIndexReady: progress.ready,
            searchIndexProcessed: progress.processed || 0,
          };
          if (progress.ready) {
            this.archiveSearchIndexError = "";
            if (this.appPage === "archive") await this.loadArchivePage(true);
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 1500));
        }
      } catch (error) {
        console.error("تعذر استكمال فهرس البحث الجزئي للأرشيف:", error);
        this.archiveSearchIndexError = this.t("archive.search_index_failed");
      } finally {
        this._archiveSearchIndexPromise = null;
      }
    })();
  },

  async loadArchivePage(reset = false) {
    if (this.archiveLoading && !reset) return;
    if (reset) {
      this.archivePageItems = [];
      this.archivePageCursor = null;
      this._archiveCloudCursor = null;
      this._archiveOutboxCursor = null;
      this._archiveCloudBuffer = [];
      this._archiveOutboxBuffer = [];
      this._archiveCloudHasMore = navigator.onLine && firestoreSync.isAvailable();
      this._archiveOutboxHasMore = true;
      this.archiveHasMore = true;
      this.archiveError = "";
      this.archiveIndexMeta = null;
    }
    if (!this.archiveHasMore && !reset) return;

    const requestId = ++this.archiveRequestId;
    this.archiveLoading = true;
    try {
      await this.migrateLegacyLocalArchiveToOutbox();
      if (requestId !== this.archiveRequestId) return;
      const selected = [];
      while (selected.length < 30 && requestId === this.archiveRequestId) {
        if (!this._archiveOutboxBuffer.length && this._archiveOutboxHasMore) {
          await this.refillArchivePageBuffer("outbox", requestId);
        }
        if (!this._archiveCloudBuffer.length && this._archiveCloudHasMore) {
          await this.refillArchivePageBuffer("cloud", requestId);
        }
        if (requestId !== this.archiveRequestId) return;

        const outboxItem = this._archiveOutboxBuffer[0] || null;
        const cloudItem = this._archiveCloudBuffer[0] || null;
        if (!outboxItem && !cloudItem) break;

        let next;
        if (outboxItem && cloudItem && outboxItem.tracking === cloudItem.tracking) {
          this._archiveOutboxBuffer.shift();
          this._archiveCloudBuffer.shift();
          next = this.mergeArchivePageItems(outboxItem, cloudItem);
        } else if (!cloudItem || (outboxItem && this.compareArchivePageItems(outboxItem, cloudItem) < 0)) {
          next = this._archiveOutboxBuffer.shift();
        } else {
          next = this._archiveCloudBuffer.shift();
        }

        const existingIndex = this.archivePageItems.findIndex((item) => item.tracking === next.tracking);
        const selectedIndex = selected.findIndex((item) => item.tracking === next.tracking);
        if (existingIndex >= 0) {
          this.archivePageItems.splice(existingIndex, 1, this.mergeArchivePageItems(this.archivePageItems[existingIndex], next));
        } else if (selectedIndex >= 0) {
          selected.splice(selectedIndex, 1, this.mergeArchivePageItems(selected[selectedIndex], next));
        } else {
          selected.push(next);
        }
      }

      this.archivePageItems = [...this.archivePageItems, ...selected]
        .sort((left, right) => this.compareArchivePageItems(left, right));
      this.archiveHasMore = this._archiveOutboxHasMore || this._archiveCloudHasMore ||
        this._archiveOutboxBuffer.length > 0 || this._archiveCloudBuffer.length > 0;
      this.archivePageCursor = {
        outbox: this._archiveOutboxCursor,
        cloud: this._archiveCloudCursor,
      };
      if (!this.archivePageItems.length && !navigator.onLine) {
        this.archiveError = this.t("archive.connect_to_load");
      }
      if (this.settings.archiveSyncEnabled && navigator.onLine && firestoreSync.isAvailable() &&
          !this.archiveHasMore && this._archiveOutboxHasMore === false) {
        this.syncPendingArchiveOutbox();
      }
      this.startArchiveSearchIndexMigration();
    } catch (error) {
      if (requestId === this.archiveRequestId) {
        console.error("تعذر تحميل صفحة الأرشيف:", error);
        this.archiveError = error && error.code === "resource-exhausted"
          ? this.t("archive.quota_exceeded")
          : this.t("archive.load_failed");
        this.archiveHasMore = false;
      }
    } finally {
      if (requestId === this.archiveRequestId) this.archiveLoading = false;
    }
  },

  async loadMoreArchive() {
    if (this.archiveLoading || !this.archiveHasMore) return;
    const previousCount = this.archivePageItems.length;
    await this.loadArchivePage(false);
    if (this.archivePageItems.length > previousCount) {
      this.archiveVisibleCount += 30;
    }
  },

  scheduleArchiveReload() {
    if (this.appPage !== "archive") return;
    clearTimeout(this._archiveFilterTimer);
    this._archiveFilterTimer = setTimeout(() => this.loadArchivePage(true), 250);
  },

  migrateLegacyLocalArchiveToOutbox() {
    if (legacyArchiveOutboxMigrationPromise) return legacyArchiveOutboxMigrationPromise;
    legacyArchiveOutboxMigrationPromise = (async () => {
      if (this._archivePersistenceBlocked && legacyArchiveFallback) {
        const fallbackEntries = Object.entries(legacyArchiveFallback);
        for (let offset = 0; offset < fallbackEntries.length; offset += 200) {
          const payload = fallbackEntries.slice(offset, offset + 200).map(([tracking, rawEntry]) => {
            const events = this.getRawArchiveEvents(rawEntry);
            const latest = rawEntry && rawEntry.latest ? rawEntry.latest : events[0] || rawEntry;
            return {
              tracking,
              entry: { events, latest },
              archiveSortAt: events.length
                ? new Date(events[0].lastUpdate || events[0].statusUpdatedAt || 0).getTime() || 0
                : 0,
            };
          });
          await writeArchiveOutboxEntries(payload);
        }
        this._archivePersistenceBlocked = false;
        legacyArchiveFallback = null;
        this.persistLocalSnapshot();
      }

      const rawArchive = localStorage.getItem(LOCAL_ARCHIVE_KEY);
      if (!rawArchive) return 0;
      const legacyArchive = JSON.parse(rawArchive);
      if (!legacyArchive || typeof legacyArchive !== "object") {
        throw new Error("صيغة الأرشيف المحلي القديم غير صالحة");
      }

      const entries = Object.entries(legacyArchive);
      for (let offset = 0; offset < entries.length; offset += 200) {
        const payload = entries.slice(offset, offset + 200).map(([tracking, rawEntry]) => {
          const events = this.getRawArchiveEvents(rawEntry);
          const latest = rawEntry && rawEntry.latest ? rawEntry.latest : events[0] || rawEntry;
          return {
            tracking,
            entry: { events, latest },
            archiveSortAt: events.length
              ? new Date(events[0].lastUpdate || events[0].statusUpdatedAt || 0).getTime() || 0
              : 0,
          };
        });
        await writeArchiveOutboxEntries(payload);
      }

      localStorage.removeItem(LOCAL_ARCHIVE_KEY);
      const rawData = localStorage.getItem(LOCAL_DATA_KEY);
      if (rawData) {
        const data = JSON.parse(rawData);
        if (Object.prototype.hasOwnProperty.call(data, "archive")) {
          delete data.archive;
          localStorage.setItem(LOCAL_DATA_KEY, JSON.stringify(data));
        }
      }
      return entries.length;
    })().finally(() => {
      legacyArchiveOutboxMigrationPromise = null;
    });
    return legacyArchiveOutboxMigrationPromise;
  },

  async migrateLegacyLocalArchiveToCloud() {
    if (!this.settings.archiveSyncEnabled || !navigator.onLine || !firestoreSync.isAvailable()) return 0;
    await this.migrateLegacyLocalArchiveToOutbox();
    return this.syncPendingArchiveOutbox();
  },

  async loadData() {
    const tempKeys = [
      "showScanner",
      "showAddModal",
      "showImportSummary",
      "showHistoryModal",
      "showClearDataConfirm",
    ];
    tempKeys.forEach((key) => {
      if (localStorage.getItem(key)) {
        localStorage.removeItem(key);
      }
    });

    // Local-First: قراءة localStorage ووضعها في reactive state فوراً
    const saved = localStorage.getItem(LOCAL_DATA_KEY);
    let canPersistLocalSnapshot = !saved;
    if (saved) {
      try {
        const data = JSON.parse(saved);
        try {
          await this.separateLegacyArchiveSnapshot(data, saved);
          this._archivePersistenceBlocked = false;
          legacyArchiveFallback = null;
        } catch (archiveError) {
          this._archivePersistenceBlocked = true;
          legacyArchiveFallback = data.archive || null;
          console.error("تعذر ترحيل الأرشيف القديم بأمان:", archiveError);
          this.showToast(this.t("archive.local_migration_failed"), "error", 8000);
        }
        // تحميل البيانات المحلية كبيانات أولية (لم تعد "مؤقتة" تُستبدل لاحقاً)
        this.parcels = (data.parcels || []).map((parcel) =>
          this.normalizeParcelRecord(parcel),
        );
        if (this.parcels.length > 0) this.finishParcelLoading();
        // ترحيل لمرة واحدة: تحويل الترتيب المحلي الحالي إلى قيم sortOrder صريحة
        // تُدفَع للسحابة عند أول حفظ، لتصبح الأساس الذي تعتمد عليه بقية الأجهزة
        if (localStorage.getItem('swipex_sortorder_migration_v1_done') !== 'true') {
          this.reassignParcelSortOrder();
          localStorage.setItem('swipex_sortorder_migration_v1_done', 'true');
        }
        this.archivePageItems = [];
        canPersistLocalSnapshot = true;
        this.sessionDate = data.sessionDate || null;
        this._settingsLocalUpdatedAt = data.settingsUpdatedAt || null;
        const savedSettings = data.settings || {};
        if (
          typeof savedSettings.darkMode !== "undefined" &&
          !savedSettings.themeMode
        ) {
          savedSettings.themeMode = savedSettings.darkMode ? "dark" : "light";
        }
        this.settings = { ...this.settings, ...savedSettings };
        this.normalizeTagSettings();
        if (!this.settings.themeMode) this.settings.themeMode = "auto";
        if (["rtl", "ltr", "auto"].indexOf(this.settings.direction) === -1)
          this.settings.direction = "auto";
        console.log(
          "✓ تم تحميل البيانات المحلية:",
          this.parcels.length,
          "طرد",
        );
      } catch (e) {
        console.error("❌ خطأ في تحميل البيانات المحلية:", e);
      }
    } else {
      console.log("⚠ لا توجد بيانات محلية - سيتم التحميل من السحابة فقط");
      this.archivePageItems = [];
    }

    if (canPersistLocalSnapshot) {
      this.persistLocalSnapshot();
    }
    this.pruneParcelArchiveCacheToActive().catch((error) => {
      console.error("تعذر تحميل مؤشرات سجل الأرشيف المحلي:", error);
      this.showToast(this.t("customer_history.cache_refresh_failed"), "warning");
    });

    this._settingsSnapshot = JSON.stringify(this.settings);
    this._settingsChangedKeys = [];
    // تطبيق الثيم فوراً على البيانات المحلية
    this.applyTheme();

    // المزامنة السحابية تعمل في الخلفية دون انتظارها قبل عرض الواجهة
    this.scheduleBackgroundSync();

    if (!this._archiveOnlineHandler) {
      this._archiveOnlineHandler = () => {
        this.migrateLegacyLocalArchiveToCloud()
          .catch((error) => console.error("تعذرت مزامنة الأرشيف عند عودة الاتصال:", error));
        this.queueArchiveCacheWarmup(this.parcels);
        if (this.appPage === "archive") this.loadArchivePage(true);
      };
      window.addEventListener("online", this._archiveOnlineHandler);
    }

    this.showClearDataConfirm = false;
    this.$nextTick(() => {
      this.showAddModal = false;
      this.showImportSummary = false;
      this.showHistoryModal = false;
      this.drawerOpen = false;
      this.cancelDeliveryConfirm();
      this.statusModalParcel = null;
      this.currentHistory = null;
      this.showMunicipalityDropdown = false;
    });
  },

  // اختيار أحدث نسخة من البيانات: مقارنة timestamps
  selectLatestVersion(localData, cloudData, cloudMetadata, collectionName) {
    // إذا لا توجد بيانات سحابية، استخدم المحلية
    if (!cloudData) {
      console.log(`📦 استخدام البيانات المحلية (${collectionName}): لا توجد بيانات سحابية`);
      return localData;
    }

    // إذا لا توجد بيانات محلية، استخدم السحابية
    if (!localData) {
      console.log(`☁️ استخدام البيانات السحابية (${collectionName}): لا توجد بيانات محلية`);
      return cloudData;
    }

    // الحصول على timestamps
    // الإعدادات وحدها لها طابع زمني خاص (settingsUpdatedAt) يُحدَّث فقط عند تغيّر إعداد فعلي.
    // مقارنة الإعدادات بطابع lastUpdate العام (الذي يتغيّر مع أي تعديل طرد) كانت تُرجّح
    // نسخة محلية قديمة أو افتراضية على نسخة السحابة الصحيحة — لذلك نستخدم الخاص بها فقط.
    const localTimestamp = collectionName === 'settings'
      ? (localData?.settingsUpdatedAt ? new Date(localData.settingsUpdatedAt).getTime() : 0)
      : (localData?.lastUpdate ? new Date(localData.lastUpdate).getTime() : 0);
    
    let cloudTimestamp = 0;
    if (cloudMetadata) {
      const metadataKey = `${collectionName}UpdatedAt`;
      if (cloudMetadata[metadataKey]) {
        cloudTimestamp = cloudMetadata[metadataKey].toMillis?.() || new Date(cloudMetadata[metadataKey]).getTime();
      }
    }

    // مقارنة والاختيار
    if (cloudTimestamp > localTimestamp) {
      console.log(
        `☁️ استخدام البيانات السحابية لـ "${collectionName}" (السحابة أحدث بـ ${(cloudTimestamp - localTimestamp) / 1000}s)`,
      );
      return cloudData;
    } else if (localTimestamp > cloudTimestamp) {
      console.log(
        `📦 استخدام البيانات المحلية لـ "${collectionName}" (المحلية أحدث بـ ${(localTimestamp - cloudTimestamp) / 1000}s)`,
      );
      return localData;
    } else {
      console.log(`⚖️ البيانات متطابقة الوقت (${collectionName}) - استخدام السحابية`);
      return cloudData;
    }
  },

  applyCloudData(cloud, cloudMetadata = null, localData = null) {
    let loaded = false;
    let parcelsChanged = false;

    // استخدام النسخة الممرَّرة من المحلي (إن وُجِدت) لتجنّب إعادة قراءة/تحليل
    // localStorage في كل استدعاء (خاصة في المسار التزايدي عند استدعائها
    // مرة للإعدادات ومرة للمهام).
    let localDataCache = localData;
    if (localDataCache === null) {
      const raw = localStorage.getItem("swipex_pro_v2");
      if (raw) {
        try { localDataCache = JSON.parse(raw); } catch (e) { localDataCache = null; }
      }
    }

    if (cloud) {
      // اختيار الطرود الأحدث مع حماية التعديلات المحلية على مستوى كل طرد:
      // دمج كل طرد عبر mergeIncomingParcel (النسخة الأحدث تفوز محلياً أو سحابياً).
      if (cloud.parcels) {
        const selectedParcels = localDataCache?.parcels
          ? this.selectLatestVersion(localDataCache, { parcels: cloud.parcels }, cloudMetadata, 'parcels').parcels
          : cloud.parcels;
        if (selectedParcels && selectedParcels.length > 0) {
          const selectedIds = new Set(selectedParcels.map(p => (p.tracking || p.id) || ''));
          const mergedList = selectedParcels.map((cp) => {
            const inLocal = this.parcels.find(p => (p.tracking || p.id) === (cp.tracking || cp.id));
            return inLocal ? this.mergeIncomingParcel(inLocal, cp) : this.normalizeParcelRecord(cp);
          }).filter(Boolean);
          // إبقاء أي تعديلات محلية حديثة (لم تصل للسحابة بعد) غير موجودة في القائمة المختارة
          this.parcels.forEach((lp) => {
            if (lp._localUpdatedAt && !selectedIds.has((lp.tracking || lp.id) || '')) {
              mergedList.push(lp);
            }
          });
          this.parcels = mergedList.map((parcel) => this.normalizeParcelRecord(parcel));
          parcelsChanged = true;
          loaded = true;
          console.log("✓ تم دمج الطرود الأحدثة:", mergedList.length);
        }
      }

      // اختيار الإعدادات الأحدثة
      if (cloud.settings && typeof cloud.settings === "object") {
        if (this._settingsDirty) {
          console.warn("تم تجاهل إعدادات السحابة لوجود تغييرات محلية لم تُزامن بعد");
        } else {
          const selectedSettings = localDataCache?.settings
            ? this.selectLatestVersion(localDataCache, { settings: cloud.settings }, cloudMetadata, 'settings').settings
            : cloud.settings;
          if (selectedSettings) {
            const { _sessionDate, ...restSettings } = selectedSettings;
            // استخدام أحدث sessionDate (لا نعيده لتاريخ أقدم مما هو مسجل محلياً)
            if (_sessionDate) {
              if (!this.sessionDate || new Date(_sessionDate) > new Date(this.sessionDate)) {
                this.sessionDate = _sessionDate;
              }
            }
            const nextSettings = { ...this.settings, ...restSettings };
            // لا نعيد تعيين الإعدادات إلا عند تغيّر فعلي (تفادي إعادة التجهيز الثقيلة)
            if (JSON.stringify(nextSettings) !== JSON.stringify(this.settings)) {
              this.backupSettingsSnapshot(this.settings, "cloud-overwrite");
              this.settings = nextSettings;
              this.normalizeTagSettings();
            }
            this._settingsSnapshot = JSON.stringify(this.settings);
            this._settingsChangedKeys = [];
            loaded = true;
            console.log("✓ تم تطبيق الإعدادات الأحدثة");
          }
        }
      }

      // اختيار المهام الأحدثة
      if (cloud.tasks && cloud.tasks.length > 0) {
        const selectedTasks = localDataCache?.tasks
          ? this.selectLatestVersion(localDataCache, { tasks: cloud.tasks }, cloudMetadata, 'tasks').tasks
          : cloud.tasks;
        if (selectedTasks) {
          // توحيد الشكل (ترحيل تلقائي من الشكل القديم) قبل المقارنة والتخزين
          const normalizedTasks = (window.taskStore ? window.taskStore.normalizeList(selectedTasks) : selectedTasks);
          if (JSON.stringify(normalizedTasks) !== JSON.stringify(this.tasks)) {
            this.tasks = normalizedTasks;
          }
          loaded = true;
          console.log("✓ تم تطبيق المهام الأحدثة:", normalizedTasks.length);
        }
      }
    }

    if (loaded) {
      this.syncLocalStorage();
      this.applyTheme();
      if (parcelsChanged) this.detectDuplicates();
      this.showClearDataConfirm = false;
      console.log("✓ اكتملت عملية تحميل البيانات من السحابة");
    }
    return loaded;
  },

  async loadFromCloud() {
    // منع التحميل المزدوج المتزامن
    if (this._cloudLoadPromise) {
      console.log("⏳ تحميل سحابي جارٍ بالفعل - انتظار...");
      return this._cloudLoadPromise;
    }

    this._cloudLoadPromise = this._doLoadFromCloud();
    try {
      return await this._cloudLoadPromise;
    } finally {
      this._cloudLoadPromise = null;
    }
  },

  async _doLoadFromCloud() {
    let loaded = false;

    // قراءة المحلي مرة واحدة وإعادة استخدامه عبر استدعاءات applyCloudData
    // (بدل إعادة تحليل localStorage في كل مكوّن)، مع التعامل مع تالف JSON
    let localDataCache = null;
    try {
      const raw = localStorage.getItem("swipex_pro_v2");
      if (raw) localDataCache = JSON.parse(raw);
    } catch (e) {
      localDataCache = null;
    }

    if (firestoreSync.isAvailable()) {
      this.syncStatus = "syncing";
      try {
        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(() => reject(new Error("CLOUD_TIMEOUT")), 5000),
        );

        // أ. قراءة syncMeta لهذا الجهاز لتحديد نوع التحميل
        const syncMeta = await firestoreSync.getSyncMeta();
        const isMigrated = localStorage.getItem('swipex_v2_migrated') === 'true';
        const isFirstLoad = !syncMeta || !isMigrated;

        if (isFirstLoad) {
          // ب. أول تحميل على هذا الجهاز: هجرة → تحميل تدريجي كامل لـ V2
          //    (قراءة الإعدادات/المهام الصغيرة + البيانات القديمة المجمّدة مرة واحدة للتغذية على الهجرة)
          const [cloud, cloudMetadata] = await Promise.race([
            Promise.all([firestoreSync.loadAll(), firestoreSync.loadCloudMetadata()]),
            timeoutPromise,
          ]);

          loaded = this.applyCloudData(cloud, cloudMetadata, localDataCache);
          if (this.parcels.length > 0) this.finishParcelLoading();

          // الهجرة: نسخ state الحالية (دمج محلي+سحابي) إلى V2 (تتخطّى إعادة التحميل داخلياً لتجنب التكرار)
          await this.migrateToV2Structure({
            skipReload: true,
            legacyArchive: cloud && cloud.archive,
          });

          // تحميل تدريجي للطرود من V2 مع تحديث فوري للواجهة بعد كل صفحة
          this.initialSyncProgress = { loaded: 0 };

          const onParcelsPage = (items) => {
            items.forEach((item) => {
              const tracking = (item.tracking || '').trim();
              if (!tracking) return;
              const idx = this.parcels.findIndex(p => (p.tracking || p.id) === tracking);
              const local = idx >= 0 ? this.parcels[idx] : null;
              const merged = this.mergeIncomingParcel(local, item);
              if (merged === null) {
                if (idx >= 0) this.parcels.splice(idx, 1);
              } else if (idx >= 0) {
                this.parcels.splice(idx, 1, merged);
              } else {
                this.parcels.push(merged);
              }
            });
            this.initialSyncProgress = { loaded: this.parcels.length };
            if (this.parcels.length > 0) this.finishParcelLoading();
          };

          await firestoreSync.loadAllParcelsV2({ onPage: onParcelsPage });

          this.detectDuplicates();
          this.sortParcelsByOrder();
          this.syncLocalStorage();
          this.applyTheme();
          loaded = true;

          // تسجيل اكتمال المزامنة الكاملة لهذا الجهاز
          await firestoreSync.updateSyncMeta();
        } else {
          // ج. تحميل لاحق على جهاز مزامَن مسبقًا: سحب الفروقات فقط منذ آخر مزامنة لهذا الجهاز
          const lastSyncedAtMillis = syncMeta.lastSyncedAt && typeof syncMeta.lastSyncedAt.toMillis === 'function'
            ? syncMeta.lastSyncedAt.toMillis()
            : (syncMeta.lastSyncedAt ? new Date(syncMeta.lastSyncedAt).getTime() : 0);

          // الإعدادات والمهام تبقى كتلة واحدة صغيرة تُقرأ دفعة واحدة (كما كانت)
          const [cloudMetadata, settings, tasks] = await Promise.race([
            Promise.all([
              firestoreSync.loadCloudMetadata(),
              firestoreSync.loadSettings(),
              firestoreSync.loadTasks(),
            ]),
            timeoutPromise,
          ]);

          if (settings) this.applyCloudData({ settings }, cloudMetadata, localDataCache);
          if (tasks && tasks.length) this.applyCloudData({ tasks }, cloudMetadata, localDataCache);

          // فروقات الطرود منذ آخر مزامنة (سريعة حتى مع آلاف السجلات)
          const changedParcels = await firestoreSync.pullChangedParcels(lastSyncedAtMillis);
          changedParcels.forEach((item) => this.applyIncomingParcelChange(item.tracking, item, 'modified'));

          this.detectDuplicates();
          this.syncLocalStorage();
          loaded = true;

          // تحديث syncMeta بعد نجاح السحب
          await firestoreSync.updateSyncMeta();
        }

        if (this.settings.archiveSyncEnabled) {
          this.migrateLegacyLocalArchiveToCloud().catch((error) => {
            console.error("تعذر ترحيل الأرشيف المحلي إلى السحابة:", error);
          });
        }
        try {
          await pruneParcelArchiveCache(
            this.parcels.map((parcel) => (parcel.tracking || "").trim()).filter(Boolean),
          );
          await this.refreshParcelArchiveIndicators();
          this.queueArchiveCacheWarmup(this.parcels);
        } catch (cacheError) {
          console.error("تعذر تحديث ذاكرة مؤشرات الأرشيف:", cacheError);
          this.showToast(this.t("customer_history.cache_refresh_failed"), "warning");
        }
        this.initialSyncProgress = null;
        this.syncStatus = loaded ? "synced" : "idle";
        firestoreSync._initialLoadDone = true;
        this.finishParcelLoading();
      } catch (e) {
        this.initialSyncProgress = null;
        if (e.message === "CLOUD_TIMEOUT") {
          console.log(
            "⏳ تجاوز مهلة التحميل - استخدام البيانات المحلية",
          );
          this.syncStatus = this.parcels.length > 0 ? "idle" : "error";
        } else {
          console.error("❌ خطأ في تحميل البيانات من Firestore:", e);
          this.syncStatus = "error";
        }
        // السماح بالحفظ حتى لو فشل التحميل الأولي
        firestoreSync._initialLoadDone = true;
        this.finishParcelLoading();
      }
    }
  },

  syncLocalStorage() {
    // تُحدَّث التفضيلات الصغيرة أيضاً هنا، لأن مسار المزامنة السحابية
    // يمرّ عبر applyCloudData -> syncLocalStorage دون saveSettings
    if (typeof this.persistBootPrefs === "function") this.persistBootPrefs();
    this.persistLocalSnapshot();
    console.log("✓ تم حفظ البيانات في localStorage");
  },

  normalizeTagSettings() {
    this.normalizeStatusGroups();
    if (!Array.isArray(this.settings.tags)) {
      this.settings.tags = [];
    }
    if (!this.settings.tagMetadata || typeof this.settings.tagMetadata !== "object") {
      this.settings.tagMetadata = {};
    }

    this.settings.tags.forEach((tag) => {
      const tagName = String(tag || "").trim();
      if (!tagName) return;
      if (!this.settings.tagMetadata[tagName]) {
        this.settings.tagMetadata[tagName] = {
          name: tagName,
          color: "#8b5cf6",
          scope: "global",
          municipality: "",
        };
      }
    });

    Object.keys(this.settings.tagMetadata || {}).forEach((tagName) => {
      if (!this.settings.tags.includes(tagName)) {
        delete this.settings.tagMetadata[tagName];
      }
    });
  },

  getTagNameForDisplay(tagName) {
    return tagName?.startsWith("@") ? tagName : `@${tagName || ""}`;
  },

  getTagDefinition(tagName) {
    const name = String(tagName || "").trim();
    if (!name) return null;
    const tagMetadata = this.settings.tagMetadata || {};
    const fallback = { name, color: "#8b5cf6", scope: "global", municipality: "" };
    return {
      ...fallback,
      ...(tagMetadata[name] || {}),
      name,
    };
  },

  getTagBadgeStyle(tagName) {
    const tag = this.getTagDefinition(tagName);
    const color = tag?.color || "#8b5cf6";
    return {
      backgroundColor: color,
      color: "#ffffff",
      borderColor: color,
    };
  },

  getTagScopeLabel(tagName) {
    const tag = this.getTagDefinition(tagName);
    const general = this.t ? this.t('settings.tag_scope_general') : 'عام';
    if (!tag) return general;
    if (tag.scope === 'municipality' && tag.municipality) {
      return this.t
        ? this.t('settings.tag_scope_municipality', { municipality: tag.municipality })
        : `بلدية: ${tag.municipality}`;
    }
    return general;
  },

  isTagVisibleForMunicipality(tagName, municipality = "") {
    const tag = this.getTagDefinition(tagName);
    if (!tag) return false;
    if (tag.scope !== "municipality") return true;
    return !!municipality && tag.municipality === municipality;
  },

  getAvailableTagsForMunicipality(municipality = "") {
    return (this.settings.tags || []).filter((tag) => this.isTagVisibleForMunicipality(tag, municipality));
  },

  getTagPickerOptions() {
    const parcel = this.parcels.find((p) => p.id === this.tagPickerParcelId);
    return this.getAvailableTagsForMunicipality(parcel?.municipality || "");
  },

  saveSettings() {
    this.normalizeStatusGroups();
    this.normalizeTagSettings();
    this.collectChangedSettingsKeys();
    this._settingsRevision = (this._settingsRevision || 0) + 1;
    this._settingsDirty = true;
    this._settingsLocalUpdatedAt = new Date().toISOString();
    this.persistBootPrefs();
    this.saveData({ lightweight: true, deferLocal: true });
  },

  collectChangedSettingsKeys() {
    let previous = {};
    try {
      previous = this._settingsSnapshot ? JSON.parse(this._settingsSnapshot) : {};
    } catch (e) {
      previous = {};
    }
    const keys = new Set(this._settingsChangedKeys || []);
    const current = this.settings || {};
    if (this._settingsSnapshot && JSON.stringify(previous) !== JSON.stringify(current)) {
      this.backupSettingsSnapshot(previous, "before-local-change");
    }
    new Set([...Object.keys(previous), ...Object.keys(current)]).forEach((key) => {
      if (JSON.stringify(previous[key]) !== JSON.stringify(current[key])) keys.add(key);
    });
    this._settingsChangedKeys = Array.from(keys);
    return this._settingsChangedKeys;
  },

  backupSettingsSnapshot(settings, reason) {
    if (!settings || typeof settings !== "object") return false;
    try {
      const parsed = JSON.parse(localStorage.getItem("swipex_settings_backups") || "[]");
      const backups = Array.isArray(parsed) ? parsed : [];
      const serialized = JSON.stringify(settings);
      if (backups.some((backup) => backup && JSON.stringify(backup.settings) === serialized)) return false;
      backups.unshift({ createdAt: new Date().toISOString(), reason, settings });
      localStorage.setItem("swipex_settings_backups", JSON.stringify(backups.slice(0, 10)));
      this._settingsBackupRevision = (this._settingsBackupRevision || 0) + 1;
      return true;
    } catch (e) {
      console.warn("backupSettingsSnapshot:", e);
      return false;
    }
  },

  downloadSettingsFile(settings, suffix) {
    const payload = {
      format: "swipex-settings-backup",
      version: 1,
      exportedAt: new Date().toISOString(),
      settings,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `SwiPex_Settings_${suffix}_${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },

  exportSettingsBackup() {
    this.downloadSettingsFile({ ...this.settings }, "backup");
  },

  exportPreviousSettingsBackup() {
    try {
      const backups = JSON.parse(localStorage.getItem("swipex_settings_backups") || "[]");
      if (!Array.isArray(backups) || !backups.length) return;
      this.downloadSettingsFile(backups[0].settings, "recovery");
    } catch (e) {
      console.warn("exportPreviousSettingsBackup:", e);
    }
  },

  triggerSettingsImport() {
    if (this.$refs.settingsImportInput) this.$refs.settingsImportInput.click();
  },

  handleSettingsImport(event) {
    const input = event && event.target;
    const file = input && input.files && input.files[0];
    if (!file) return;
    file.text().then((text) => {
      const parsed = JSON.parse(text);
      const imported = parsed && parsed.format === "swipex-settings-backup"
        ? parsed.settings
        : parsed && parsed.settings && typeof parsed.settings === "object"
          ? parsed.settings
          : parsed;
      if (!imported || typeof imported !== "object" || Array.isArray(imported)) {
        throw new Error("invalid settings backup");
      }
      if (!Object.keys(this.settings).some((key) => Object.prototype.hasOwnProperty.call(imported, key))) {
        throw new Error("settings backup contains no known setting keys");
      }
      if (!window.confirm(this.t("settings.import_confirm"))) return;
      this.backupSettingsSnapshot(this.settings, "before-import");
      const { _sessionDate, ...settings } = imported;
      this.settings = { ...this.settings, ...settings };
      this.normalizeStatusGroups();
      this.normalizeTagSettings();
      this.saveSettings();
      this.showToast(this.t("settings.imported"), "success");
    }).catch((e) => {
      console.error("handleSettingsImport:", e);
      this.showToast(this.t("settings.import_failed"), "error");
    }).finally(() => {
      if (input) input.value = "";
    });
  },

  // كتابة تفضيلات الواجهة في مفتاح صغير مستقل ('swipex_prefs')
  // ليعيد boot-prefs.js قراءته في <head> قبل أول paint بلا تحليل
  // 'swipex_pro_v2' كاملاً (قد يكون ميغابايتات مع آلاف الطرود).
  persistBootPrefs() {
    try {
      localStorage.setItem(
        "swipex_prefs",
        JSON.stringify({
          language: this.settings.language,
          direction: this.settings.direction,
          themeMode: this.settings.themeMode,
        }),
      );
    } catch (e) {
      console.warn("persistBootPrefs:", e);
    }
  },

  // ========== Favorite Phones ==========
  isFavoriteParcel(parcel) {
    if (
      !this.settings.favoritePhonesEnabled ||
      !this.settings.favoritePhones.length
    )
      return false;
    return this.settings.favoritePhones.some(
      (fav) => {
        const favPhone = typeof fav === 'string' ? fav : fav.phone;
        return favPhone === parcel.phone || favPhone === parcel.phone2;
      }
    );
  },

  getFavoriteInfo(parcel) {
    if (!this.settings.favoritePhones.length) return null;
    return this.settings.favoritePhones.find((fav) => {
      const favPhone = typeof fav === 'string' ? fav : fav.phone;
      return favPhone === parcel.phone || favPhone === parcel.phone2;
    }) || null;
  },

  applyFavoriteToParcel(parcel) {
    const fav = this.getFavoriteInfo(parcel);
    if (!fav) return;
    if (typeof fav === 'string') {
      this.showToast(this.t('msg.favorites_no_data'), 'info');
      return;
    }
    let applied = false;
    if (fav.name) { parcel.receiver = fav.name; applied = true; }
    if (fav.municipality) { parcel.municipality = fav.municipality; applied = true; }
    if (applied) {
      this.markParcelDirty(parcel);
      this.saveData();
      this.showToast(this.t('msg.favorites_applied'), 'success');
    } else {
      this.showToast(this.t('msg.favorites_no_name'), 'info');
    }
  },

  openFavInfo(parcel) {
    this.favInfoParcelId = parcel.id;
  },

  applyFavInfoToParcel() {
    const parcel = this.parcels.find(p => p.id === this.favInfoParcelId);
    if (parcel) {
      this.applyFavoriteToParcel(parcel);
    }
    this.favInfoParcelId = null;
  },

  openNoteModal(parcel) {
    this.smartTagSortingPaused = true;
    this.noteModalParcelId = parcel ? parcel.id : null;
    this.noteModalParcel = parcel;
    this.showNoteModal = true;
  },

  closeNoteModal() {
    // مصالحة الملاحظة مع الكائن الحي: قد يُستبدل مرجع الطرد أثناء الدمج/المزامنة
    const modalParcel = this.noteModalParcel;
    if (modalParcel) {
      const live =
        (this.parcels || []).find((p) => p.id === modalParcel.id) || null;
      if (live && live !== modalParcel) {
        if ((live.notes || "") !== (modalParcel.notes || "")) {
          live.notes = modalParcel.notes || "";
        }
        this.markParcelDirty(live);
      } else if (live) {
        this.markParcelDirty(live);
      } else {
        this.markParcelDirty(modalParcel);
      }
    }
    this.saveData();
    this.showNoteModal = false;
    this.noteModalParcel = null;
    this.noteModalParcelId = null;
    this.resumeSmartTagSorting();
  },

  addFavoritePhone() {
    const phone = (this.newFavoritePhone || "").trim();
    const name = (this.newFavoriteName || "").trim();
    const municipality = (this.newFavoriteMunicipality || "").trim();
    if (!phone) return;
    const exists = this.settings.favoritePhones.some(
      (fav) => (typeof fav === 'string' ? fav : fav.phone) === phone
    );
    if (exists) return;
    this.settings.favoritePhones.push({
      phone,
      name,
      municipality
    });
    this.newFavoritePhone = "";
    this.newFavoriteName = "";
    this.newFavoriteMunicipality = "";
    this.saveSettings();
  },

  removeFavoritePhone(phone) {
    this.settings.favoritePhones = this.settings.favoritePhones.filter(
      (fav) => (typeof fav === 'string' ? fav : fav.phone) !== phone,
    );
    this.saveSettings();
  },

  addParcelToFavorites(parcel) {
    if (!this.settings.favoritePhonesEnabled) {
      this.settings.favoritePhonesEnabled = true;
    }
    let added = [];
    const phoneExists = (p) => this.settings.favoritePhones.some(
      (fav) => (typeof fav === 'string' ? fav : fav.phone) === p
    );
    if (parcel.phone && !phoneExists(parcel.phone)) {
      this.settings.favoritePhones.push({
        phone: parcel.phone,
        name: parcel.receiver || '',
        municipality: parcel.municipality || ''
      });
      added.push(parcel.phone);
    }
    if (parcel.phone2 && !phoneExists(parcel.phone2)) {
      this.settings.favoritePhones.push({
        phone: parcel.phone2,
        name: parcel.receiver || '',
        municipality: parcel.municipality || ''
      });
      added.push(parcel.phone2);
    }
    if (added.length > 0) {
      this.saveSettings();
      this.showToast(this.t('msg.favorites_added', { list: added.join(this.t('common.list_separator')) }), 'success');
    } else {
      this.showToast(this.t('msg.favorites_exists'), 'info');
    }
  },

  // ========== Duplicates Detection ==========
  detectDuplicates() {
    const phoneCount = {};
    this.parcels.forEach((p) => {
      const phones = [p.phone, p.phone2].filter(Boolean);
      const uniquePhones = [...new Set(phones)];
      uniquePhones.forEach((phone) => {
        phoneCount[phone] = (phoneCount[phone] || 0) + 1;
      });
    });
    this.parcels.forEach((p) => {
      const phones = [p.phone, p.phone2].filter(Boolean);
      const uniquePhones = [...new Set(phones)];
      let bestCount = 0;
      let bestPhone = "";
      uniquePhones.forEach((phone) => {
        const count = phoneCount[phone] || 0;
        if (count > bestCount) {
          bestCount = count;
          bestPhone = phone;
        }
      });
      p.duplicateCount = bestCount;
      p.duplicatePhone = bestPhone;
    });
  },

  // ========== Import & Merge ==========
  getTodayString() {
    const now = new Date();
    return (
      now.getFullYear() +
      "-" +
      String(now.getMonth() + 1).padStart(2, "0") +
      "-" +
      String(now.getDate()).padStart(2, "0")
    );
  },

  async archiveCurrentParcels() {
    if (this.parcels.some((parcel) => !(parcel.tracking || "").trim())) {
      const error = new Error("تعذر أرشفة طرد لا يحمل رقم تتبع");
      this.showToast(this.t("archive.missing_tracking"), "error", 8000);
      throw error;
    }
    const records = new Map();
    this.parcels.forEach((p) => {
      const tracking = (p.tracking || "").trim();
      if (!tracking) return;
      const event = {
        eventId: "",
        status: p.status,
        statusUpdatedAt: p.statusUpdatedAt || p.updatedAt || new Date().toISOString(),
        notes: p.notes || "",
        tag: p.tag || null,
        location: this.normalizeLocation(p.location),
        lastUpdate: new Date().toISOString(),
        amount: p.amount || 0,
        municipality: p.municipality || "",
        receiver: p.receiver || "",
        phone: p.phone || "",
        phone2: p.phone2 || "",
        smsSent: p.smsSent || false,
        senderSmsSent: p.senderSmsSent || false,
        sender: p.sender || "",
        type: p.type || "",
        content: p.content || "",
        createdDate: p.createdDate || p.insertedAt || "",
        senderPhone: p.senderPhone || "",
        recipientAddress: p.recipientAddress || "",
        isMultiPiece: p.isMultiPiece || false,
        piecesCount: typeof p.piecesCount === "number" ? p.piecesCount : 1,
        subTrackings: Array.isArray(p.subTrackings) ? p.subTrackings : [],
        openingAllowed: typeof p.openingAllowed === "boolean"
          ? p.openingAllowed
          : null,
      };
      event.eventId = archiveOutboxEventId(tracking, event);
      const current = records.get(tracking);
      const previousEvents = current
        ? current.entry.events
        : (Array.isArray(p.history) ? p.history : []);
      const mergedEntry = mergeArchiveOutboxRecord(
        { tracking, entry: { events: previousEvents } },
        { tracking, entry: { events: [event] } },
      ).entry;
      records.set(tracking, {
        tracking,
        entry: mergedEntry,
        archiveSortAt: new Date(mergedEntry.latest.lastUpdate || mergedEntry.latest.statusUpdatedAt || 0).getTime() || 0,
      });
    });
    try {
      await this.queueArchiveEntries(Array.from(records.values()));
    } catch (error) {
      console.error("تعذر حفظ الأرشيف محلياً:", error);
      this.showToast(this.t("archive.local_save_failed"), "error", 8000);
      throw error;
    }
    try {
      await clearParcelArchiveCache();
      this.archiveIndicators = {};
    } catch (error) {
      console.error("تعذر تنظيف ذاكرة السجلات المرتبطة بعد الأرشفة:", error);
      this.showToast(this.t("customer_history.cache_cleanup_failed"), "warning");
    }
    if (this._dirtyParcels) records.forEach((record) => this._dirtyParcels.add(record.tracking));
    this.syncPendingArchiveOutbox();
    return records.size;
  },

  // أرشفة ذرّية لليوم السابق عند بدء يوم جديد:
  // - ينتظر اكتمال أول تحميل للإعدادات من السحابة (حتى لا نعمل على نسخة محلية فقط)
  // - يقارن sessionDate بتاريخ اليوم
  // - عند تغيّر اليوم: يحفظ الأرشيف محلياً قبل إزالة الطرود النشطة ثم يبدأ جلسة جديدة
  async ensureCurrentWorkDay() {
    if (firestoreSync._initialLoadDone === false && this._cloudLoadPromise) {
      await this._cloudLoadPromise;
    }
    const today = this.getTodayString();
    let archived = 0;
    if (this.sessionDate && this.sessionDate !== today && this.parcels.length > 0) {
      console.log("📦 أرشفة " + this.parcels.length + " طرد من يوم " + this.sessionDate + "...");
      await this.archiveCurrentParcels();
      archived = this.parcels.length;
      this.parcels = [];
      this.sessionDate = today;
      this._settingsDirty = true;
      this.saveData();
      console.log("✓ تم أرشفة " + archived + " طرد وحفظها");
    }
    if (!this.sessionDate) {
      this.sessionDate = today;
      this._settingsDirty = true;
    }
    return archived;
  },

  async manualArchive() {
    if (this.parcels.length === 0) {
      this.showToast(this.t("msg.nothing_to_archive"), "info");
      return;
    }
    const count = this.parcels.length;
    console.log("📦 أرشفة يدوية: " + count + " طرد...");
    try {
      await this.archiveCurrentParcels();
    } catch (error) {
      return;
    }
    this.parcels = [];
    this.sessionDate = this.getTodayString();
    this._settingsDirty = true;
    this.saveData();
    this.showToast(this.t("msg.archived_ok", { count: count }), "success");
  },

  toggleArchiveSync(enabled) {
    this.settings.archiveSyncEnabled = enabled;

    if (enabled) {
      this.migrateLegacyLocalArchiveToCloud()
        .catch((error) => {
          console.error("تعذرت مزامنة الأرشيف:", error);
          this.showToast(this.t("archive.load_failed"), "error");
        });
    }

    this.showToast(this.t(enabled ? 'msg.archive_sync_on' : 'msg.archive_sync_off'), 'info');
    this.saveSettings();
  },

  async syncArchiveToCloud() {
    if (!firestoreSync.isAvailable()) {
      this.showToast(this.t("msg.cloud_unavailable"), "error");
      return;
    }
    if (!this.settings.archiveSyncEnabled) {
      this.showToast(this.t("msg.archive_sync_off"), "warning");
      return;
    }
    try {
      const synced = await this.migrateLegacyLocalArchiveToCloud();
      const remaining = await countArchiveOutboxEntries();
      if (remaining > 0) {
        this.showToast(this.t("archive.sync_pending", { count: remaining }), "warning");
      } else if (synced > 0) {
        this.showToast(this.t("archive.sync_complete", { count: synced }), "success");
      } else {
        this.showToast(this.t("msg.archive_empty"), "info");
      }
    } catch (e) {
      console.error('syncArchiveToCloud:', e);
      this.showToast(this.t("msg.sync_failed"), "error");
    }
  },

  openArchiveExportDialog() {
    this.showArchiveExportDialog = true;
  },

  confirmArchiveExport(filteredOnly) {
    this.showArchiveExportDialog = false;
    this.exportArchive(filteredOnly);
  },

  async exportArchive(filteredOnly = false) {
    try {
      const archive = await this.getAllArchiveEntries();
      let archiveEntries = Object.entries(archive);
      if (filteredOnly) {
        const query = String(this.archiveSearch || '').trim().toLocaleLowerCase().replace(/\s+/g, ' ');
        archiveEntries = archiveEntries.filter(([tracking, data]) => {
          const latest = this.getArchiveEvents(data)[0] || {};
          if (query && !firestoreSync.getArchiveSearchPrefixes(tracking, data).includes(query)) return false;
          if (this.archiveStatusFilter && latest.status !== this.archiveStatusFilter) return false;
          if (this.archiveMunicipalityFilter && latest.municipality !== this.archiveMunicipalityFilter) return false;
          if (this.archiveTagFilter && latest.tag !== this.archiveTagFilter) return false;
          return true;
        });
      }
      const archiveCount = archiveEntries.length;
      if (!archiveCount) {
        this.showToast(this.t("msg.no_archive_export"), "info");
        return;
      }
      await window.loadHeavyLib('xlsx');

      const rows = [];
      archiveEntries.forEach(([tracking, data]) => {
        const events = this.getArchiveEvents(data);
        events.forEach((event, idx) => {
          rows.push({
            "رقم التتبع": tracking,
            "الترتيب": idx + 1,
            "آخر تحديث": event.statusUpdatedAt || event.lastUpdate || "",
            "الحالة": event.status || "",
            "ملاحظات": event.notes || "",
            "التمييز": event.tag || "",
            "المبلغ": event.amount || 0,
            "البلدية": event.municipality || "",
            "المستلم": event.receiver || "",
            "الهاتف": event.phone || "",
            "الهاتف 2": event.phone2 || "",
            "SMS مستلم": event.smsSent ? "نعم" : "لا",
            "SMS مرسل": event.senderSmsSent ? "نعم" : "لا",
          });
        });
      });

      const ws = XLSX.utils.json_to_sheet(rows);
      ws['!cols'] = [
        { wch: 20 }, { wch: 8 },  { wch: 20 },
        { wch: 15 }, { wch: 40 }, { wch: 15 },
        { wch: 10 }, { wch: 15 }, { wch: 25 },
        { wch: 15 }, { wch: 15 }, { wch: 12 },
        { wch: 12 },
      ];

      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "الأرشيف");
      XLSX.writeFile(wb, `SwiPex_Archive_${new Date().toISOString().slice(0, 10)}.xlsx`);
      this.showToast(this.t('msg.archive_exported', { count: archiveCount }), "success");
    } catch (error) {
      console.error("تعذر تصدير الأرشيف:", error);
      this.showToast(error.message || this.t("msg.archive_export_failed"), "error");
    }
  },

  async getAllArchiveEntries() {
    const archive = {};
    let localCursor = null;
    do {
      const page = await readArchiveOutboxPage(localCursor, 100);
      page.records.forEach((record) => {
        archive[record.tracking] = record.entry;
      });
      localCursor = page.cursor;
      if (!page.hasMore) break;
    } while (true);

    const rawLegacy = localStorage.getItem(LOCAL_ARCHIVE_KEY);
    if (rawLegacy) {
      const legacy = JSON.parse(rawLegacy);
      Object.assign(archive, this.mergeArchiveEntries(legacy, archive));
    }

    if (this.settings.archiveSyncEnabled) {
      if (!navigator.onLine || !firestoreSync.isAvailable()) {
        throw new Error(this.t("archive.export_requires_connection"));
      }
      let cursor = null;
      do {
        const page = await firestoreSync.loadArchivePage({ pageSize: 100, cursor, search: '' });
        const cloud = Object.fromEntries(page.items.map((entry) => [entry.tracking, entry]));
        Object.assign(archive, this.mergeArchiveEntries(archive, cloud));
        cursor = page.cursor;
        if (!page.hasMore) break;
      } while (true);
    }
    return archive;
  },

  openArchiveImport() {
    if (this.$refs.archiveImportInput) {
      this.$refs.archiveImportInput.click();
    }
  },

  async handleArchiveImport(event) {
    await window.loadHeavyLib('xlsx');
    const file = event.target.files && event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (e) => {
      try {
        const data = new Uint8Array(e.target.result);
        const workbook = XLSX.read(data, { type: "array" });
        const sheet = workbook.Sheets[workbook.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json(sheet);

        const archiveMap = {};
        rows.forEach(row => {
          const tracking = (row["رقم التتبع"] || "").toString().trim();
          if (!tracking) return;
          if (!archiveMap[tracking]) archiveMap[tracking] = [];
          archiveMap[tracking].push({
            status: row["الحالة"] || "",
            notes: row["ملاحظات"] || "",
            tag: row["التمييز"] || null,
            lastUpdate: row["آخر تحديث"] || new Date().toISOString(),
            amount: row["المبلغ"] || 0,
            municipality: row["البلدية"] || "",
            receiver: row["المستلم"] || "",
            phone: row["الهاتف"] || "",
            phone2: row["الهاتف 2"] || "",
            smsSent: row["SMS مستلم"] === "نعم",
            senderSmsSent: row["SMS مرسل"] === "نعم",
          });
        });

        const trackings = Object.keys(archiveMap);
        const pendingItems = await readArchiveOutboxEntries(trackings);
        const localMap = Object.fromEntries(pendingItems.map((record) => [record.tracking, record.entry]));
        let cloudItems = [];
        if (this.settings.archiveSyncEnabled && navigator.onLine && firestoreSync.isAvailable()) {
          cloudItems = await firestoreSync.loadArchiveEntriesForTrackings(trackings);
        }
        const existingMap = this.mergeArchiveEntries(
          localMap,
          Object.fromEntries(cloudItems.map((item) => [item.tracking, item])),
        );
        const importedMap = {};
        let added = 0;
        let updated = 0;
        Object.entries(archiveMap).forEach(([tracking, rawEvents]) => {
          rawEvents.sort((a, b) => new Date(b.lastUpdate || 0) - new Date(a.lastUpdate || 0));
          rawEvents.forEach((item) => { item.eventId = archiveOutboxEventId(tracking, item); });
          if (existingMap[tracking]) {
            updated++;
          } else {
            added++;
          }
          importedMap[tracking] = { events: rawEvents, latest: rawEvents[0] };
        });

        const merged = this.mergeArchiveEntries(importedMap, existingMap);
        await this.queueArchiveEntries(Object.entries(merged).map(([tracking, entry]) => ({
          tracking,
          entry,
          archiveSortAt: new Date(entry.latest && (entry.latest.lastUpdate || entry.latest.statusUpdatedAt) || 0).getTime() || 0,
        })));
        this.syncPendingArchiveOutbox();
        this.archiveVisibleCount = 30;
        if (this.appPage === 'archive') this.loadArchivePage(true);
        this.showToast(this.t('msg.archive_imported', { added: added, updated: updated }), "success");
      } catch (error) {
        console.error("Archive import failed:", error);
        this.showToast(this.t("msg.archive_import_failed"), "error");
      } finally {
        event.target.value = "";
      }
    };
    reader.onerror = () => {
      this.showToast(this.t("msg.archive_read_failed"), "error");
      event.target.value = "";
    };
    reader.readAsArrayBuffer(file);
  },

  async findAndMerge(newParcels) {
    let stats = {
      total: newParcels.length,
      new: 0,
      updated: 0,
      duplicates: 0,
      archived: 0,
    };

    // إذا كان يوم جديد → أرشف الطرود القديمة وابدأ من جديد (بشكل ذرّي مع حفظ فوري)
    stats.archived = await this.ensureCurrentWorkDay();

    // بناء خريطة الطرود الحالية بـ tracking
    const existingMap = new Map();
    this.parcels.forEach((p) => {
      const t = (p.tracking || "").trim();
      if (t) existingMap.set(t, p);
    });

    const knownArchive = await this.loadArchiveCandidatesForParcels(newParcels, { includeCloudPhone: false });

    const processedParcels = [...this.parcels];
    const newlyAddedParcels = [];

    newParcels.forEach((newParcel) => {
      const tracking = (newParcel.tracking || "").trim();

      // مكرر في نفس اليوم → تجاهل (الحالة والملاحظات محفوظة)
      if (tracking && existingMap.has(tracking)) {
        stats.duplicates++;
        return;
      }

      // هل له سجل في الأرشيف؟
      const archivedData = knownArchive[tracking];
      const archiveEvents = archivedData ? this.getArchiveEvents(archivedData) : [];
      const latestArchivedEvent = archiveEvents.length ? archiveEvents[0] : null;
      const hasImportedStatus =
        newParcel.status && newParcel.status !== "دون إجراء";
      const hasImportedNotes = newParcel.notes && newParcel.notes.trim() !== "";

      if (latestArchivedEvent) {
        const merged = {
          ...newParcel,
          expanded: false,
          isUpdated: true,
          history: archiveEvents,
          smsSent: latestArchivedEvent.smsSent || false,
          senderSmsSent: latestArchivedEvent.senderSmsSent || false,
          insertedAt: this._nowTimestamp(),
          // الحالة وحدها تُعاد دائماً إلى "دون إجراء" (يوم عمل جديد)، ما لم يحمل PDF حالة صريحة
          status: hasImportedStatus ? newParcel.status : "دون إجراء",
          // بقية الحقول: تُعتمَد البيانات المحفوظة سابقاً (من آخر تعديل يدوي قبل الأرشفة)
          // على بيانات PDF الجديدة، لأن الأخيرة قد تكون بيانات المرسل الأصلية غير المصحَّحة
          notes: latestArchivedEvent.notes || (hasImportedNotes ? newParcel.notes : ""),
          receiver: latestArchivedEvent.receiver || newParcel.receiver || "",
          municipality: latestArchivedEvent.municipality || newParcel.municipality || "",
          phone: latestArchivedEvent.phone || newParcel.phone || "",
          phone2: latestArchivedEvent.phone2 || newParcel.phone2 || "",
          tag: latestArchivedEvent.tag || newParcel.tag || null,
          location: this.normalizeLocation(
            newParcel.location || latestArchivedEvent.location,
          ),
          sender: newParcel.sender || latestArchivedEvent.sender || "",
          type: newParcel.type || latestArchivedEvent.type || "",
          content: newParcel.content || latestArchivedEvent.content || "",
          createdDate: newParcel.createdDate || latestArchivedEvent.createdDate || "",
          senderPhone: newParcel.senderPhone || latestArchivedEvent.senderPhone || "",
          recipientAddress: newParcel.recipientAddress || latestArchivedEvent.recipientAddress || "",
        };
        merged.updatedAt = new Date().toISOString();
        this.markParcelDirty(merged);
        processedParcels.push(this.normalizeParcelRecord(merged));
        newlyAddedParcels.push(processedParcels[processedParcels.length - 1]);
        stats.updated++;
      } else {
        const created = {
          ...newParcel,
          expanded: false,
          isUpdated: false,
          history: null,
          insertedAt: this._nowTimestamp(),
          status: hasImportedStatus ? newParcel.status : "دون إجراء",
          notes: hasImportedNotes ? newParcel.notes : "",
          location: this.normalizeLocation(newParcel.location),
        };
        created.updatedAt = new Date().toISOString();
        this.markParcelDirty(created);
        processedParcels.push(this.normalizeParcelRecord(created));
        newlyAddedParcels.push(processedParcels[processedParcels.length - 1]);
        stats.new++;
      }

      existingMap.set(tracking, newParcel);
    });

    this.parcels = processedParcels.map((parcel) =>
      this.normalizeParcelRecord(parcel),
    );
    this.cacheArchiveHistoryForParcels(newlyAddedParcels, knownArchive).catch((error) => {
      console.error("تعذر حفظ سجل الأرشيف المرتبط محلياً:", error);
      this.showToast(this.t("customer_history.cache_save_failed"), "warning");
    });
    this.reassignParcelSortOrder();
    this.detectDuplicates();

    const phoneCount = {};
    this.parcels.forEach((p) => {
      const phones = [p.phone, p.phone2].filter(Boolean);
      const uniquePhones = [...new Set(phones)];
      uniquePhones.forEach((phone) => {
        phoneCount[phone] = (phoneCount[phone] || 0) + 1;
      });
    });
    stats.duplicates += Object.values(phoneCount).filter(
      (count) => count > 1,
    ).length;

    if (
      this.settings.favoritePhonesEnabled &&
      this.settings.favoritePhones.length
    ) {
      stats.favorites = this.parcels.filter((p) =>
        this.isFavoriteParcel(p),
      ).length;
    }

    this.importStats = stats;
    return stats;
  },

  // ========== Customer History (سجل العميل) ==========
  getCustomerHistoryCount(parcel) {
    const tracking = parcel && (parcel.tracking || "").trim();
    return tracking && this.archiveIndicators[tracking]
      ? this.archiveIndicators[tracking].customerCount
      : 0;
  },

  getParcelHistoryCount(parcel) {
    const tracking = parcel && (parcel.tracking || "").trim();
    if (!tracking) return 0;
    const indicator = this.archiveIndicators[tracking];
    if (indicator) return indicator.historyCount;
    return Array.isArray(parcel.history) ? parcel.history.length : 0;
  },

  async openCustomerHistory(parcel) {
    if (!parcel) return;
    const tracking = (parcel.tracking || '').trim();
    const phones = [parcel.phone, parcel.phone2].filter(Boolean).map(String);
    const phoneSignature = this.getParcelArchivePhoneSignature(parcel);
    const phoneDigits = new Set(phones.map((phone) => phone.replace(/\D/g, "")).filter(Boolean));
    const isLocallyRelated = (record) =>
      (record.owners || []).includes(tracking) ||
      (record.phones || []).some((phone) => phoneDigits.has(String(phone).replace(/\D/g, "")));
    this.customerHistoryParcel = parcel;
    this.customerHistoryData = [];
    this.customerHistoryPhoneSuggestions = [];
    this.customerHistoryLoading = true;
    this.showCustomerHistory = true;

    try {
      const [cachedRecords, pendingRecords] = await Promise.all([
        readParcelArchiveCache(isLocallyRelated),
        readArchiveOutboxByPhones(phones),
      ]);
      const merged = this.mergeArchiveEntries(
        Object.fromEntries(cachedRecords.map((record) => [record.tracking, record.entry])),
        Object.fromEntries(pendingRecords.map((record) => [record.tracking, record.entry])),
      );
      this.setCustomerHistoryResults(merged, tracking, phones);
      this.customerHistoryLoading = false;

      this.ensureLocalArchiveForParcels([parcel]).then(async () => {
        if (!this.showCustomerHistory || !this.customerHistoryParcel ||
            this.customerHistoryParcel.tracking !== tracking ||
            this.getParcelArchivePhoneSignature(this.customerHistoryParcel) !== phoneSignature) return;
        const [updatedCache, updatedPending] = await Promise.all([
          readParcelArchiveCache(isLocallyRelated),
          readArchiveOutboxByPhones(phones),
        ]);
        const updated = this.mergeArchiveEntries(
          Object.fromEntries(updatedCache.map((record) => [record.tracking, record.entry])),
          Object.fromEntries(updatedPending.map((record) => [record.tracking, record.entry])),
        );
        this.setCustomerHistoryResults(updated, tracking, phones);
      }).catch((error) => {
        console.error("تعذر تحديث سجل العميل من السحابة:", error);
        this.showToast(this.t("customer_history.cache_refresh_failed"), "warning");
      });
    } catch (error) {
      console.error("تعذر تحميل سجل العميل:", error);
      this.showToast(this.t("customer_history.load_failed"), "error");
    } finally {
      this.customerHistoryLoading = false;
    }
  },

  setCustomerHistoryResults(archiveEntries, tracking, phones) {
    const results = Object.entries(archiveEntries)
      .filter(([itemTracking]) => itemTracking !== tracking)
      .map(([itemTracking, data]) => {
        const latest = this.getArchiveEvents(data)[0] || {};
        return { tracking: itemTracking, ...latest };
      })
      .sort((left, right) =>
        new Date(right.lastUpdate || right.statusUpdatedAt || 0) -
        new Date(left.lastUpdate || left.statusUpdatedAt || 0),
      );
    const currentPhones = new Set(phones);
    const phoneSuggestions = new Set();
    results.forEach((item) => {
      [item.phone, item.phone2].filter(Boolean).forEach((phone) => {
        if (!currentPhones.has(String(phone))) phoneSuggestions.add(phone);
      });
    });
    this.customerHistoryData = results;
    this.customerHistoryPhoneSuggestions = Array.from(phoneSuggestions).sort();
  },

  copyCustomerHistoryDetails(item) {
    if (!item || !this.customerHistoryParcel) return false;

    const parcel = this.customerHistoryParcel;
    parcel.municipality = item.municipality || '';
    parcel.tag = item.tag || '';
    parcel.notes = item.notes || '';

    const copied =
      parcel.municipality === (item.municipality || '') &&
      parcel.tag === (item.tag || '') &&
      parcel.notes === (item.notes || '');
    if (!copied) {
      this.showToast(this.t('msg.save_failed'), 'error');
      return false;
    }

    this.markParcelDirty(parcel);
    try {
      this.saveData();
    } catch (e) {
      console.error('فشل نسخ بيانات سجل العميل:', e);
      this.showToast(this.t('msg.save_failed'), 'error');
      return false;
    }

    this.showToast(this.t('msg.tag_notes_copied'), 'success');
    this.closeCustomerHistory();
    return true;
  },

  closeCustomerHistory() {
    this.showCustomerHistory = false;
    this.customerHistoryParcel = null;
    this.customerHistoryData = [];
    this.customerHistoryPhoneSuggestions = [];
    this.customerHistoryLoading = false;
  },

  // ========== History ==========
  openArchiveHistory(item) {
    if (!item) return;
    if (!item.events || !item.events.length) return;
    this.currentHistory = this.getArchiveEvents(item);
    this.showHistoryModal = true;
  },

  async showHistory(parcel) {
    if (!parcel) return;
    const tracking = (parcel.tracking || "").trim();
    let archivedData = tracking
      ? this.archivePageItems.find((item) => item.tracking === tracking)
      : null;
    if (!archivedData && tracking) {
      try {
        await this.migrateLegacyLocalArchiveToOutbox();
        const [cacheRecords, localRecords, cloudItems] = await Promise.all([
          readParcelArchiveCache((record) =>
            record.tracking === tracking && (record.owners || []).includes(tracking),
          ),
          readArchiveOutboxEntries([tracking]),
          navigator.onLine && firestoreSync.isAvailable()
            ? firestoreSync.loadArchiveEntriesForTrackings([tracking])
            : Promise.resolve([]),
        ]);
        const cacheMap = Object.fromEntries(cacheRecords.map((record) => [record.tracking, record.entry]));
        const localMap = Object.fromEntries(localRecords.map((record) => [record.tracking, record.entry]));
        const cloudMap = Object.fromEntries(cloudItems.map((item) => [item.tracking, item]));
        archivedData = this.mergeArchiveEntries(
          this.mergeArchiveEntries(cacheMap, localMap),
          cloudMap,
        )[tracking] || null;
        if (archivedData && cloudItems.length) {
          await this.cacheArchiveHistoryForParcels([parcel], { [tracking]: archivedData }, { includeCloudPhone: false });
        }
      } catch (error) {
        console.error("تعذر تحميل سجل الطرد:", error);
        this.showToast(this.t("archive.load_failed"), "error");
      }
    }
    if (archivedData) {
      this.currentHistory = this.getArchiveEvents(archivedData);
    } else if (parcel.history) {
      const historyEntries = Array.isArray(parcel.history) ? parcel.history : [parcel.history];
      this.currentHistory = historyEntries
        .map((event) => this.normalizeArchiveEntry(event))
        .filter(Boolean)
        .sort((a, b) => new Date(b.lastUpdate || 0) - new Date(a.lastUpdate || 0));
    } else {
      this.showToast(this.t("archive.no_history"), "info");
      return;
    }
    this.showHistoryModal = true;
  },

  hasArchiveHistory(parcel) {
    return this.getParcelHistoryCount(parcel) > 0;
  },

  formatDate(isoString) {
    if (!isoString) return "";
    const date = new Date(isoString);
    return date.toLocaleDateString(this.currentLocale(), {
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: this.hourCycle(),
    });
  },

  // ========== Touch/Swipe Handlers ==========
  startParcelSelectionPress(parcel, event) {
    if (!parcel || this.selectionMode || (event && event.button !== 0)) return;
    const target = event && event.target;
    if (target && target.closest && target.closest("button, a, input, textarea, select, label, .handle")) return;

    this.cancelParcelSelectionPress();
    this.selectionPressParcelId = parcel.id;
    this.selectionPressTimer = setTimeout(() => {
      this.selectionPressTimer = null;
      this.selectionLongPressTriggered = true;
      this.enterParcelSelection(parcel.id);
    }, 550);
  },

  finishParcelSelectionPress() {
    if (this.selectionPressTimer) {
      clearTimeout(this.selectionPressTimer);
      this.selectionPressTimer = null;
    }
    if (!this.selectionLongPressTriggered) this.selectionPressParcelId = null;
  },

  suppressSelectionLongPressClick(event) {
    if (!this.selectionLongPressTriggered) return;
    this.selectionLongPressTriggered = false;
    this.selectionPressParcelId = null;
    event.preventDefault();
    event.stopPropagation();
  },

  cancelParcelSelectionPress() {
    if (this.selectionPressTimer) clearTimeout(this.selectionPressTimer);
    this.selectionPressTimer = null;
    this.selectionPressParcelId = null;
    this.selectionLongPressTriggered = false;
  },

  enterParcelSelection(parcelId) {
    this.selectionMode = true;
    this.selectedParcelIds = [parcelId];
    this.showSelectionActions = false;
    this.showFabMenu = false;
    this.$nextTick(() => this.initSortable());
  },

  handleParcelCardClick(parcel, event) {
    // نقرة متبقيّة بعد سحب منفَّذ (اتصال/ياليدين): لا تفتح ولا تطوي البطاقة
    if (Date.now() < SWIPE.suppressClickUntil) {
      SWIPE.suppressClickUntil = 0;
      if (event) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    if (this.selectionLongPressTriggered && this.selectionPressParcelId === parcel.id) {
      this.selectionLongPressTriggered = false;
      this.selectionPressParcelId = null;
      if (event) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    if (this.selectionMode) {
      this.toggleParcelSelection(parcel.id);
      if (event) event.stopPropagation();
      return;
    }
    // ميزة «تحديد توسيع البطاقة» (اختيارية ومعطّلة افتراضياً): عند تفعيلها
    // يبقى التوسيع محصوراً بزر السحب، وإلا يتوسّع الطرد بالضغط عليه مثلما كان
    if (this.settings.expandHandleOnly) return;
    this.toggleExpand(parcel.id);
  },

  // ========== Drag Handle (زر السحب) ==========
  // الأدوار: ضغطة واحدة = توسيع/طيّ البطاقة · ضغط مستمر = سحب وإعادة ترتيب
  //          · في وضع التحديد يعرض مكانه مربع اختيار الطرد
  // أيقونة زر السحب: ≡ مطوية · ⇅ أثناء الضغط المستمر (جاهزية السحب) · ↑ عند التوسيع
  // تُستدعى كدالة لا كمعرّف مباشر في القالب: المعرّفات التي تبدأ بشرطة سفلية (_x)
  // لا يُحلّها نطاق with(_ctx) في مُركِّب Vue (محجوزة لمساعدات المُركّك)
  // فتُرمي ReferenceError وتُسقط عرض الصفحة بالكامل.
  getDragHandleIcon(parcel) {
    if (parcel && parcel.expanded) return "fa-angles-up";
    return this._dragHandleArmed ? "fa-up-down" : "fa-grip-lines";
  },

  handleDragHandlePressStart(event) {
    if (!event || (typeof event.button === "number" && event.button !== 0)) return;
    this.cleanupDragHandlePress();
    this._dragHandleSuppressClick = false;
    this._dragHandleMoved = false;
    this._dragHandleLongPress = false;
    this._dragHandleArmed = false;
    const startX = event.clientX;
    const startY = event.clientY;
    const onMove = (ev) => {
      if (Math.abs(ev.clientX - startX) > 10 || Math.abs(ev.clientY - startY) > 10) {
        this._dragHandleMoved = true;
      }
    };
    const onUp = () => {
      // انتهى الضغط: أخفِ جاهزية السحب لكن اترك النتيجة (نيّة السحب) لنقرة الرفع
      this._dragHandleArmed = false;
      this.cleanupDragHandlePress();
    };
    this._dragHandlePressTimer = setTimeout(() => {
      this._dragHandlePressTimer = null;
      // ضغط مستمر = نيّة سحب، فلا يُعتبر ضغطة توسيع عند الرفع
      this._dragHandleLongPress = true;
      this._dragHandleArmed = true;
    }, 400);
    this._dragHandlePressCleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", onUp, { passive: true });
    window.addEventListener("pointercancel", onUp, { passive: true });
  },

  cleanupDragHandlePress() {
    if (this._dragHandlePressTimer) {
      clearTimeout(this._dragHandlePressTimer);
      this._dragHandlePressTimer = null;
    }
    if (typeof this._dragHandlePressCleanup === "function") this._dragHandlePressCleanup();
    this._dragHandlePressCleanup = null;
  },

  handleDragHandleClick(parcel, event) {
    this.cleanupDragHandlePress();
    // سبق سحب الفعل (Sortable) أو تحريك كبير أو ضغط مستمر → ليست ضغطة للتوسيع
    const wasDrag = this._dragHandleSuppressClick || this._dragHandleMoved || this._dragHandleLongPress;
    this._dragHandleSuppressClick = false;
    this._dragHandleMoved = false;
    this._dragHandleLongPress = false;
    this._dragHandleArmed = false;
    if (wasDrag) return;
    if (event) event.stopPropagation();
    this.toggleExpand(parcel.id);
  },

  toggleParcelSelection(parcelId) {
    const selected = new Set(this.selectedParcelIds || []);
    if (selected.has(parcelId)) selected.delete(parcelId);
    else selected.add(parcelId);
    if (!selected.size) {
      this.exitParcelSelection();
      return;
    }
    this.selectedParcelIds = Array.from(selected);
    this.showSelectionActions = false;
  },

  exitParcelSelection() {
    this.cancelParcelSelectionPress();
    this.selectionMode = false;
    this.selectedParcelIds = [];
    this.showSelectionActions = false;
    this.showFabMenu = false;
    this.$nextTick(() => this.initSortable());
  },

  requestDeleteSelected() {
    if (!this.selectedParcelIds.length) return;
    this.showSelectionActions = false;
    this.deleteConfirmId = null;
    this.showDeleteConfirm = true;
  },

  cancelDeleteConfirm() {
    this.showDeleteConfirm = false;
    this.deleteConfirmId = null;
  },

  confirmDeleteSelected() {
    const selected = new Set(this.selectedParcelIds || []);
    const deleted = this.parcels.filter((parcel) => selected.has(parcel.id));
    deleted.forEach((parcel) => this.markParcelDirty(parcel));
    if (deleted.length) {
      this.parcels = this.parcels.filter((parcel) => !selected.has(parcel.id));
      this.saveData();
      this.detectDuplicates();
      this.pruneParcelArchiveCacheToActive().catch((error) => {
        console.error("تعذر تنظيف سجلات الطرود المحذوفة من الذاكرة المحلية:", error);
        this.showToast(this.t("customer_history.cache_cleanup_failed"), "warning");
      });
      this.showToast(this.t('selection.deleted', { count: deleted.length }), 'success');
    }
    this.cancelDeleteConfirm();
    this.exitParcelSelection();
    this.$nextTick(() => this.initSortable());
  },

  openBulkStatusModal() {
    if (!this.selectedParcelIds.length) return;
    this.showSelectionActions = false;
    this.bulkStatusTargetName = '';
    this.showBulkStatusModal = true;
  },

  closeBulkStatusModal() {
    this.showBulkStatusModal = false;
    this.bulkStatusTargetName = '';
  },

  confirmBulkStatusChange() {
    if (!this.bulkStatusTargetName) return;
    const selected = new Set(this.selectedParcelIds || []);
    const updatedAt = new Date().toISOString();
    const changed = this.parcels.filter((parcel) => selected.has(parcel.id));
    changed.forEach((parcel) => {
      if (parcel.status !== this.bulkStatusTargetName) {
        parcel.status = this.bulkStatusTargetName;
        parcel.statusUpdatedAt = updatedAt;
      }
      this.markParcelDirty(parcel);
    });
    this.saveData();
    this.closeBulkStatusModal();
    this.showToast(this.t('selection.status_changed', {
      count: changed.length,
      status: this.statusLabel(this.bulkStatusTargetName),
    }), 'success');
    this.exitParcelSelection();
  },

  // ---------- إعدادات السحب ----------
  swipeThresholdPx() {
    const s = this.settings && this.settings.swipeSensitivity;
    if (s === "low") return 96;
    if (s === "high") return 64;
    return 80;
  },

  swipeActions() {
    // 'swapped' يعكس الجهتين: يسار = اتصال · يمين = ياليدين
    const swapped = this.settings && this.settings.swipeHandedness === "swapped";
    return swapped
      ? { right: "yalidine", left: "call" }
      : { right: "call", left: "yalidine" };
  },

  // إعدادات السحب من الإعدادات (يُستدعى من صفحة الإعدادات أيضاً)
  setSwipeOption(key, value) {
    const allowed = ["swipeHandedness", "swipeSensitivity", "swipeCallMode"];
    if (!this.settings || allowed.indexOf(key) === -1) return;
    if (this.settings[key] === value) return;
    this.settings[key] = value;
    this.saveSettings();
  },

  // نصوص الدليل تتبع جهة السحب المختارة حتى لا يتناقض الشرح مع الإعداد
  guideCardSwipeRightBody() {
    return this.settings.swipeHandedness === "swapped"
      ? this.t("guide.card.swipe_left_body")
      : this.t("guide.card.swipe_right_body");
  },

  guideCardSwipeLeftBody() {
    return this.settings.swipeHandedness === "swapped"
      ? this.t("guide.card.swipe_right_body")
      : this.t("guide.card.swipe_left_body");
  },

  guideShortcutRightDesc() {
    return this.settings.swipeHandedness === "swapped"
      ? this.t("guide.shortcuts.swipe_left_desc")
      : this.t("guide.shortcuts.swipe_right_desc");
  },

  guideShortcutLeftDesc() {
    return this.settings.swipeHandedness === "swapped"
      ? this.t("guide.shortcuts.swipe_right_desc")
      : this.t("guide.shortcuts.swipe_left_desc");
  },

  guideYalidineSwipeLabel() {
    return this.settings.swipeHandedness === "swapped"
      ? this.t("guide.yalidine.swipe_label_right")
      : this.t("guide.yalidine.swipe_label");
  },

  guideCommCallBody() {
    return this.settings.swipeHandedness === "swapped"
      ? this.t("guide.comm.call_body_swapped")
      : this.t("guide.comm.call_body");
  },

  // ---------- بدء السحب ----------
  touchStart(e, parcel) {
    if (this.selectionMode || parcel.expanded) return;
    if (SWIPE.id !== null) return; // سحب قائم بالفعل أو إصبع إضافي
    const t = e.touches[0];
    const el = e.currentTarget;
    if (!t || !el) return;
    SWIPE.id = parcel.id;
    SWIPE.touchId = t.identifier;
    SWIPE.el = el;
    SWIPE.host = el.parentElement;
    SWIPE.bgCall = SWIPE.host ? SWIPE.host.querySelector(".swipe-background-left") : null;
    SWIPE.bgYalidine = SWIPE.host ? SWIPE.host.querySelector(".swipe-background-right") : null;
    // قلب محتوى وألوان الحافتين عند الوضع المعكوس (تُزول مع resetSwipe)
    if (SWIPE.host) {
      SWIPE.host.classList.toggle(
        "swipe-swapped",
        !!(this.settings && this.settings.swipeHandedness === "swapped")
      );
      // قصّ حدود الرسم أثناء السحب: يمنع مدّ تحويل البطاقة منطقة رسم
      // المستند كل إطار في الصفحات العربية (تُزول في resetSwipe)
      SWIPE.host.classList.add("swipe-drag");
    }
    SWIPE.startX = t.clientX;
    SWIPE.startY = t.clientY;
    SWIPE.w = el.offsetWidth || 320;
    SWIPE.rawDx = 0;
    SWIPE.dx = 0;
    SWIPE.lastP = -1;
    SWIPE.axis = null;
    SWIPE.armed = false;
    SWIPE.raf = 0;
    SWIPE.lastX = t.clientX;
    SWIPE.lastT = e.timeStamp || performance.now();
    SWIPE.velocity = 0;
    // تهيئة الطبقة والانتقال مسبقاً — بلا انتظار إعادة رسم من Vue
    el.style.transition = "none";
    el.style.willChange = "transform";
  },

  swipeActiveTouch(e) {
    const list = e.touches;
    if (!list || !list.length) return null;
    if (SWIPE.touchId == null) return list[0];
    for (let i = 0; i < list.length; i++) {
      if (list[i].identifier === SWIPE.touchId) return list[i];
    }
    return null;
  },

  // ---------- حركة السحب ----------
  touchMove(e) {
    if (SWIPE.id === null || !SWIPE.el) return;
    const touch = this.swipeActiveTouch(e);
    if (!touch) return;

    const diffX = touch.clientX - SWIPE.startX;
    const diffY = touch.clientY - SWIPE.startY;

    // قفل المحور: أول حركة واضحة (>6px) تحدّد الاتجاه
    if (SWIPE.axis === null) {
      if (Math.abs(diffX) < 6 && Math.abs(diffY) < 6) return;
      // أي حركة تُلغى ضغطة التحديد المطوّل المصاحبة للسحب
      this.cancelParcelSelectionPress();
      if (Math.abs(diffY) > Math.abs(diffX)) {
        // تمرير عمودي عادي: نُنهي السحب فوراً دون أي حركة رجوع
        this.resetSwipe(false);
        return;
      }
      SWIPE.axis = "x";
    }
    if (SWIPE.axis !== "x") return;
    if (e.cancelable) e.preventDefault();

    // سرعة الإصبع — تُستعمل عند الرفع للكشف عن السحب السريع القصير
    const now = e.timeStamp || performance.now();
    const dt = now - SWIPE.lastT;
    if (dt > 0) {
      const instant = (touch.clientX - SWIPE.lastX) / dt;
      SWIPE.velocity = SWIPE.velocity * 0.7 + instant * 0.3;
      SWIPE.lastX = touch.clientX;
      SWIPE.lastT = now;
    }

    SWIPE.rawDx = diffX;
    if (!SWIPE.raf) SWIPE.raf = requestAnimationFrame(() => this.applySwipeFrame());
  },

  // كتابة إطار واحد: ممانعة مطاطية · كشف الهدف · نسبة الإنجاز · نبضة العتبة
  applySwipeFrame() {
    SWIPE.raf = 0;
    const el = SWIPE.el;
    if (!el) return;

    // ممانعة مطاطية: ما تجاوز عرض البطاقة يتحرّك بـ 35% من سرعته
    const w = SWIPE.w || el.offsetWidth || 320;
    let dx = SWIPE.rawDx;
    const abs = Math.abs(dx);
    if (abs > w) dx = (dx < 0 ? -1 : 1) * (w + (abs - w) * 0.35);
    SWIPE.dx = dx;
    el.style.transform = `translate3d(${dx}px,0,0)`;

    // كشف الهدف المكشوف: زرقاء=اتصال عند السحب يميناً · حمراء=ياليدين يساراً
    if (SWIPE.bgCall) SWIPE.bgCall.style.display = dx > 6 ? "flex" : "none";
    if (SWIPE.bgYalidine) SWIPE.bgYalidine.style.display = dx < -6 ? "flex" : "none";

    // نسبة الإنجاز نحو العتبة (تكبير تدريجي لأيقونة الهدف)
    const th = this.swipeThresholdPx();
    const p = Math.min(1, abs / th);
    if (SWIPE.host && Math.abs(p - SWIPE.lastP) >= 0.02) {
      SWIPE.lastP = p;
      SWIPE.host.style.setProperty("--swipe-p", p.toFixed(3));
    }

    // عبور العتبة: نبضة واحدة + تمييز بصري لاعب أن الإجراء مقبول
    const armed = abs >= th;
    if (armed !== SWIPE.armed) {
      SWIPE.armed = armed;
      if (SWIPE.host) SWIPE.host.classList.toggle("swipe-armed", armed);
      if (armed && typeof navigator !== "undefined" && navigator.vibrate) {
        try {
          navigator.vibrate(10);
        } catch (err) {
          /* الجهاز لا يدعم الاهتزاز */
        }
      }
    }
  },

  // ---------- انتهاء السحب ----------
  touchEnd(e, parcel) {
    if (this.selectionMode) {
      this.resetSwipe(false);
      return;
    }
    if (SWIPE.id === null || String(SWIPE.id) !== String(parcel.id)) return;

    const dx = SWIPE.dx;
    const th = this.swipeThresholdPx();
    const sameSign = dx !== 0 && (SWIPE.velocity === 0 || (SWIPE.velocity > 0) === (dx > 0));
    // التنفيذ عند تجاوز العتبة، أو بسحب سريع قصير (flick) — وهو ما يجعل
    // الإحساس سريعاً عند العمل المتتابع
    const flick = Math.abs(dx) >= 24 && Math.abs(SWIPE.velocity) >= 0.5 && sameSign;
    const commit = Math.abs(dx) >= th || flick;
    const dir = commit ? (dx > 0 ? "right" : "left") : null;

    this.resetSwipe(Math.abs(dx) > 0.5);
    if (!dir) return;

    // النقرة المتبقيّة بعد السحب لا تفتح ولا تطوي البطاقة
    SWIPE.suppressClickUntil = Date.now() + 600;

    const action = this.swipeActions()[dir];
    if (action === "call") this.swipeCallAction(parcel);
    else if (action === "yalidine") this.openYalidine(parcel.tracking, parcel);
  },

  // مقاطعة المتصفح للإيماءة (مكالمة واردة، فتح الإشعارات، تدخّل تمرير)
  touchCancel() {
    if (SWIPE.id === null) return;
    this.resetSwipe(Math.abs(SWIPE.dx) > 0.5);
  },

  onCardPointerCancel() {
    this.cancelParcelSelectionPress();
    if (SWIPE.id !== null) this.resetSwipe(Math.abs(SWIPE.dx) > 0.5);
  },

  // إعادة البطاقة إلى مكانها وتصفير كل آليات السحب
  resetSwipe(animate) {
    if (SWIPE.raf) {
      cancelAnimationFrame(SWIPE.raf);
      SWIPE.raf = 0;
    }
    const el = SWIPE.el;
    const host = SWIPE.host;
    if (el) {
      if (animate) {
        el.style.transition = "transform .3s cubic-bezier(.175,.885,.32,1.275)";
        el.style.transform = "translate3d(0,0,0)";
        const node = el;
        setTimeout(() => {
          // لا نلمس العنصر إن بدأ سحب جديد عليه خلال فترة الحركة
          if (SWIPE.el !== node) {
            node.style.transition = "";
            node.style.transform = "";
          }
        }, 340);
      } else {
        el.style.transition = "";
        el.style.transform = "";
      }
      el.style.willChange = "";
    }
    if (host) {
      host.classList.remove("swipe-armed");
      host.classList.remove("swipe-swapped");
      host.style.setProperty("--swipe-p", "0");
      // القصّ يبقى حتى نهاية ارتداد البطاقة: التحريك يعيد تحويلها فيعود
      // مدّ منطقة الرسم كل إطار. نؤجل الإزالة، ونبقيها إن بدأ سحب جديد
      // على اللفّة نفسها خلال فترة الارتداد
      if (animate) {
        const slot = host;
        setTimeout(() => {
          if (SWIPE.host !== slot) slot.classList.remove("swipe-drag");
        }, 340);
      } else {
        host.classList.remove("swipe-drag");
      }
    }
    if (SWIPE.bgCall) SWIPE.bgCall.style.display = "none";
    if (SWIPE.bgYalidine) SWIPE.bgYalidine.style.display = "none";

    SWIPE.id = null;
    SWIPE.touchId = null;
    SWIPE.el = null;
    SWIPE.host = null;
    SWIPE.bgCall = null;
    SWIPE.bgYalidine = null;
    SWIPE.dx = 0;
    SWIPE.rawDx = 0;
    SWIPE.w = 0;
    SWIPE.lastP = -1;
    SWIPE.axis = null;
    SWIPE.armed = false;
    SWIPE.velocity = 0;
  },

  // إجراء السحب حين كان الهدف «اتصال»
  swipeCallAction(parcel) {
    if (!parcel || !parcel.phone) return;
    // 'picker' = نافذة الاختيار عند وجود رقمين (السلوك القديم)
    if (this.settings.swipeCallMode === "picker" && parcel.phone2) {
      this.phonePickerParcel = parcel;
      this.showPhonePickerModal = true;
      return;
    }
    // 'chip' = اتصال فوري بالرقم الأول + شريحة صغيرة للرقم الثاني
    this.callPhone(parcel.phone);
    if (parcel.phone2) this.showSecondPhoneChip(parcel);
  },

  showSecondPhoneChip(parcel) {
    if (SWIPE.secondPhoneTimer) clearTimeout(SWIPE.secondPhoneTimer);
    this.swipeSecondPhone = { phone: parcel.phone2 };
    SWIPE.secondPhoneTimer = setTimeout(() => {
      SWIPE.secondPhoneTimer = 0;
      this.swipeSecondPhone = null;
    }, 8000);
  },

  callSecondPhone() {
    if (!this.swipeSecondPhone) return;
    const phone = this.swipeSecondPhone.phone;
    this.dismissSecondPhoneChip();
    this.callPhone(phone);
  },

  dismissSecondPhoneChip() {
    if (SWIPE.secondPhoneTimer) {
      clearTimeout(SWIPE.secondPhoneTimer);
      SWIPE.secondPhoneTimer = 0;
    }
    this.swipeSecondPhone = null;
  },

  selectPhoneAndCall(phone) {
    this.callPhone(phone);
    this.showPhonePickerModal = false;
    this.phonePickerParcel = null;
  },

  // ========== Filters ==========
  toggleSearch() {
    if (!this.showFilters && this.directSearch) {
      this.clearSearchText();
      return;
    }

    this.showFilters = !this.showFilters;
    if (this.showFilters) {
      this.$nextTick(() => {
        if (this.$refs.searchInput) {
          this.$refs.searchInput.focus();
        }
      });
    }
  },

  clearSearchText() {
    this.directSearch = "";
  },

  clearFilters() {
    this.cancelQuickStatusLongPress(true);
    this.filters.search = "";
    this.filters.municipality = "";
    this.filters.status = "";
    this.filters.tag = "";
    this.filters.favorite = false;
    this.saveFilters();
    // إعادة تهيئة Sortable بعد تطبيق المرشح
    this.$nextTick(() => {
      this.initSortable();
    });
  },

  filterByPhone(phone) {
    // وضع رقم الهاتف في حقل البحث الحالي المؤقت مع الحفاظ على باقي الفلاتر النشطة
    // دون إظهار لوحة البحث: يُطبَّق البحث مباشرة على الرقم
    const query = String(phone || "").trim();
    if (!query) return;
    this.directSearch = query;
    // تطبيق البحث عبر آلية حقل البحث المعتادة ثم إعادة تهيئة Sortable
    this.$nextTick(() => {
      this.initSortable();
    });
  },

  quickFilterStatus(statusName) {
    if (this.quickStatusLongPressTriggered) {
      const suppressClick = this.quickStatusLongPressStatus === statusName;
      this.quickStatusLongPressTriggered = false;
      this.quickStatusLongPressStatus = null;
      if (suppressClick) return;
    }

    if (Array.isArray(this.filters.status)) {
      const next = this.filters.status.includes(statusName)
        ? this.filters.status.filter((status) => status !== statusName)
        : [...this.filters.status, statusName];
      // خروج تلقائي من وضع التحديد المتعدد عند إلغاء آخر حالة محددة
      this.filters.status = next.length === 0 ? "" : next;
    } else {
      this.filters.status = this.filters.status === statusName ? "" : statusName;
    }
    this.saveFilters();
    // إعادة تهيئة Sortable بعد تطبيق المرشح
    this.$nextTick(() => {
      this.initSortable();
    });
  },

  isQuickStatusSelected(statusName) {
    return Array.isArray(this.filters.status)
      ? this.filters.status.includes(statusName)
      : this.filters.status === statusName;
  },

  startQuickStatusLongPress(statusName, event) {
    if (event && event.button !== 0) return;
    this.cancelQuickStatusLongPress(true);
    this.quickStatusLongPressTriggered = false;
    this.quickStatusLongPressStatus = statusName;
    this.quickStatusLongPressTimer = setTimeout(() => {
      const selectedStatuses = Array.isArray(this.filters.status)
        ? [...this.filters.status]
        : this.filters.status
          ? [this.filters.status]
          : [];
      if (!selectedStatuses.includes(statusName)) selectedStatuses.push(statusName);
      this.quickStatusLongPressTriggered = true;
      this.filters.status = selectedStatuses;
      this.saveFilters();
      this.quickStatusLongPressTimer = null;
    }, 500);
  },

  finishQuickStatusLongPress() {
    if (this.quickStatusLongPressTimer) {
      clearTimeout(this.quickStatusLongPressTimer);
      this.quickStatusLongPressTimer = null;
    }
    if (!this.quickStatusLongPressTriggered) this.quickStatusLongPressStatus = null;
  },

  cancelQuickStatusLongPress(resetTriggered = false) {
    this.finishQuickStatusLongPress();
    if (resetTriggered) {
      this.quickStatusLongPressTriggered = false;
      this.quickStatusLongPressStatus = null;
    }
  },

  saveFilters() {
    localStorage.setItem("swipex_filters", JSON.stringify(this.filters));
  },

  loadFilters() {
    const saved = localStorage.getItem("swipex_filters");
    if (saved) {
      try {
        const filters = JSON.parse(saved);
        this.filters = { ...this.filters, ...filters };
        // تطبيع مصفوفة حالات فارغة قديمة إلى الوضع الافتراضي
        if (Array.isArray(this.filters.status) && this.filters.status.length === 0) {
          this.filters.status = "";
        }
      } catch (e) {
        console.error("خطأ في تحميل الفلاتر:", e);
      }
    }
  },

  // ========== Sortable ==========
  // تُهيَّئ قائمة الطرود مرة واحدة وتبقى قائمة.
  // إعادة الإنشاء في كل تغيير كانت السبب الرئيسي في البطؤ:
  //  1) تدمير المثيل أثناء السحب يقطع سلوك السحب فجأة (تعليق).
  //  2) destroy + create في كل تغيير للقائمة المفلترة تكلفة غير ضرورية.
  async initSortable() {
    await window.loadHeavyLib('sortable');
    const el = document.getElementById("sortable-list");
    if (!el) return;
    // لا تُعاد التهيئة أثناء السحب إطلاقاً
    if (this._sortDragging) return;

    if (this.sortableInstance && this.sortableInstance.el === el) {
      // نفس العنصر: حدّث خيار المعطّل فقط (وضع التحديد) دون إعادة إنشاء
      this.sortableInstance.options.disabled = !!this.selectionMode;
      return;
    }
    if (this.sortableInstance) {
      this.sortableInstance.destroy();
      this.sortableInstance = null;
    }
    this.sortableInstance = Sortable.create(el, {
      disabled: !!this.selectionMode,
      handle: ".handle",
      animation: 120,
      // بدون delay: مع delay كان على اللمس "الثبات 100ms" قبل بدء السحب،
      // وأي حركة أصغر من ~3px خلالها تُلغي السحب صامتاً → سحب متأخّر ومتقطّع.
      scroll: true,
      scrollSensitivity: 100,
      scrollSpeed: 16,
      ghostClass: "opacity-50",
      chosenClass: "shadow-2xl",
      dragClass: "cursor-grabbing",
      // أعلام تُقرأ من handleScroll/initSortable فقط (غير مستخدمة في القالب
      // فلا تُسبّب إعادة رسم عند تغيّرها)
      onStart: () => {
        this._sortDragging = true;
        // سحب حقيقي من زر السحب → أي نقرة لاحقة ليست ضغطة توسيع
        this._dragHandleSuppressClick = true;
        this._dragHandleArmed = false;
      },
      onEnd: (evt) => {
        this._sortDragging = false;
        this._dragHandleArmed = false;
        // أثناء المزامنة الأولية تتغيّر القوائم من الخلفية؛ تجنّب إعادة الترتيب
        // اعتماداً على فهارس قد تصبح خاطئة (المستخدم يستطيع السحب بعد اكتمالها).
        if (this.initialSyncProgress) return;
        if (evt.oldIndex == null || evt.newIndex == null || evt.oldIndex === evt.newIndex) return;

        const list = this.filteredParcels;
        const movedParcel = list[evt.oldIndex];
        const targetParcel = list[evt.newIndex];

        if (!movedParcel || !targetParcel || movedParcel.id === targetParcel.id) return;

        const oldGlobalIndex = this.parcels.findIndex(
          (p) => p.id === movedParcel.id,
        );
        const newGlobalIndex = this.parcels.findIndex(
          (p) => p.id === targetParcel.id,
        );

        if (
          oldGlobalIndex !== -1 &&
          newGlobalIndex !== -1 &&
          oldGlobalIndex !== newGlobalIndex
        ) {
          const item = this.parcels.splice(oldGlobalIndex, 1)[0];
          this.parcels.splice(newGlobalIndex, 0, item);
          this.reassignParcelSortOrder();
          // حفظ مؤجّل: تُعرض النتيجة فوراً ثم تُكتب البيانات بعد استقرار الواجهة
          this.saveDataDeferred();
        }
      },
    });
  },

  // ========== Status Methods ==========
  // خريطة حالات مُبنى مرّة واحدة: بدل .find() لكل بطاقة في كل إعادة رسم
  // (تُعاد بناؤها تلقائياً عند تغيّر قائمة allStatuses نفسها أو طولها)
  statusAttrMap() {
    const list = this.allStatuses || [];
    if (this._stMapSrc !== list || this._stMapLen !== list.length) {
      this._stMapSrc = list;
      this._stMapLen = list.length;
      const map = new Map();
      for (let i = 0; i < list.length; i++) map.set(list[i].name, list[i]);
      this._stMap = map;
    }
    return this._stMap;
  },

  getStatusColor(status) {
    const s = this.statusAttrMap().get(status);
    return s ? s.color : "border-gray-300";
  },

  getStatusBorderColor(status) {
    const s = this.statusAttrMap().get(status);
    if (s && s.hex) return s.hex;
    if (s && s.isCustom) {
      const custom = (this.settings.customStatuses || []).find((item) => item.name === status);
      if (custom && custom.hex) return custom.hex;
    }

    const borderColorHex = {
      "border-gray-300": "#d1d5db",
      "border-gray-400": "#9ca3af",
      "border-orange-400": "#fb923c",
      "border-yellow-400": "#fbbf24",
      "border-blue-400": "#60a5fa",
      "border-green-500": "#10b981",
      "border-red-500": "#ef4444",
      "border-violet-500": "#8b5cf6",
      "border-pink-500": "#ec4899",
      "border-cyan-500": "#06b6d4"
    };
    if (s && borderColorHex[s.color]) return borderColorHex[s.color];

    const defaultColors = {
      "دون إجراء": "#d1d5db",
      "في الإنتظار": "#fb923c",
      "تم التسليم": "#10b981",
      "مغلق": "#fbbf24",
      "لا يرد": "#fbbf24",
      "رقم خاطئ": "#fbbf24",
      "مؤجل للغد": "#60a5fa",
      "إلغاء الطلبية": "#ef4444"
    };
    return defaultColors[status] || "#d1d5db";
  },

  getStatusDotColor(status) {
    const s = this.statusAttrMap().get(status);
    return s ? s.dot : "bg-gray-300";
  },

  openStatusModal(parcel) {
    // فتح النافذة لطرد آخر يلغي أي عدّاد تعليق لطرد سابق
    this.cancelDeliveryConfirm();
    this.statusModalParcel = parcel;
  },

  startStatusLongPress(statusName, event) {
    if (event) {
      event.stopPropagation();
    }
    this.clearStatusLongPress();
    this.statusLongPressTriggered = false;
    this.statusLongPressStatus = statusName;
    this.statusLongPressTimer = setTimeout(() => {
      this.statusLongPressTriggered = true;
      const parcel = this.statusModalParcel;
      if (!parcel) return;
      // الضغط المطوّل تطبيق مباشر؛ لا توقفه احتفال التسليم.
      this.cancelDeliveryConfirm();
      this.statusModalParcel = null;
      this.closeStatusSmsConfirm();
      this.setParcelStatus(parcel, statusName, null, { skipCelebration: true });
      if (!['دون إجراء', 'في الإنتظار'].includes(statusName) && parcel.tracking) {
        this.openYalidine(parcel.tracking, parcel);
      }
      // علبة حوار إرسال SMS تُفتح بعد فتح ياليند لتظهر عند العودة للتطبيق
      if (!this.shouldSkipStatusSmsConfirm(parcel, statusName)) {
        this.statusSmsConfirmParcel = parcel;
        this.statusSmsConfirmStatus = statusName;
        this.showStatusSmsConfirm = true;
      }
    }, 550);
  },

  handleStatusPointerUp(statusName, event) {
    if (event) {
      event.stopPropagation();
    }
    this.clearStatusLongPress();
    if (this.statusLongPressTriggered) {
      this.statusLongPressTriggered = false;
      this.statusLongPressStatus = null;
      return;
    }
  },

  handleStatusClick(statusName, event) {
    if (event) {
      event.preventDefault();
      event.stopPropagation();
    }
    if (this.statusLongPressTriggered) {
      this.statusLongPressTriggered = false;
      this.statusLongPressStatus = null;
      return;
    }
    if (!this.statusModalParcel) return;

    if (statusName === "تم التسليم" && this.settings.deliveryConfirmEnabled !== false) {
      const parcel = this.statusModalParcel;
      this.statusModalParcel = null; // إغلاق القائمة فوراً
      this.startDeliveryConfirm(parcel, statusName);
      return;
    }

    this.changeStatus(this.statusModalParcel, statusName);
  },

  clearStatusLongPress() {
    if (this.statusLongPressTimer) {
      clearTimeout(this.statusLongPressTimer);
      this.statusLongPressTimer = null;
    }
  },

  // ========== تأكيد "تم التسليم" بعد 3 ثوانٍ (دائرة × في وسط البطاقة) ==========
  startDeliveryConfirm(parcel, statusName) {
    this.clearDeliveryConfirm();
    const seconds = Math.max(1, Math.min(30, Number(this.settings.deliveryConfirmSeconds) || 3));
    const o = this._celebrationOrigin(parcel);
    this.pendingDeliveryConfirm = {
      parcelId: parcel.id,
      x: o.x,
      y: o.y,
      seconds,
      token: ++this._celebrationToken,
    };
    this._deliveryConfirmTimer = setTimeout(() => {
      this._deliveryConfirmTimer = null;
      this.pendingDeliveryConfirm = null;
      this.changeStatus(this._liveParcel(parcel) || parcel, statusName);
    }, seconds * 1000);
  },

  cancelDeliveryConfirm() {
    this.clearDeliveryConfirm();
    this.pendingDeliveryConfirm = null;
  },

  clearDeliveryConfirm() {
    if (this._deliveryConfirmTimer) {
      clearTimeout(this._deliveryConfirmTimer);
      this._deliveryConfirmTimer = null;
    }
  },

  // يعيد الكائن الحي للطرد من القائمة (قد يُستبدل المرجع أثناء الدمج/المزامنة)
  _liveParcel(parcel) {
    if (!parcel || parcel.id == null) return parcel || null;
    const live = (this.parcels || []).find((p) => p.id === parcel.id);
    return live || parcel;
  },

  setParcelStatus(parcel, newStatus, onSaved, options = {}) {
    const saveStatus = () => {
      const target = this._liveParcel(parcel) || parcel;
      if (!target) return;
      if (target.status !== newStatus) {
        target.status = newStatus;
        target.statusUpdatedAt = new Date().toISOString();
      }
      this.markParcelDirty(target);
      this.saveData();
      if (onSaved) onSaved(target);
    };

    if (newStatus === "تم التسليم" && !options.skipCelebration) {
      this.celebrateDelivered(parcel, saveStatus);
    } else {
      saveStatus();
    }
  },

  isStatusSmsEnabled(newStatus) {
    return (
      (newStatus === "مغلق" && this.settings.smsOnStatusClosed) ||
      (newStatus === "لا يرد" && this.settings.smsOnStatusNoAnswer) ||
      (newStatus === "رقم خاطئ" && this.settings.smsOnStatusWrongNumber)
    );
  },

  // توفير الرسائل: تخطي نافذة التأكيد إذا الطرد من يوم سابق وتم مراسله
  shouldSkipStatusSmsConfirm(parcel, newStatus) {
    if (!this.isStatusSmsEnabled(newStatus)) return true;
    const alreadySent = newStatus === "رقم خاطئ" ? parcel.senderSmsSent : parcel.smsSent;
    return Boolean(this.settings.smsSaving && parcel.isUpdated && alreadySent);
  },

  changeStatus(parcel, newStatus) {
    // لا تفتح Yalidine عند النقر العادي؛ فقط عند الضغط المطوّل.
    if (this.isStatusSmsEnabled(newStatus)) {
      if (this.shouldSkipStatusSmsConfirm(parcel, newStatus)) {
        this.setParcelStatus(parcel, newStatus);
        this.statusModalParcel = null;
        return;
      }
      this.statusSmsConfirmParcel = parcel;
      this.statusSmsConfirmStatus = newStatus;
      this.showStatusSmsConfirm = true;
      this.statusModalParcel = null;
      return;
    }

    this.statusModalParcel = null;
    this.setParcelStatus(parcel, newStatus);
  },

  // بناء رسالة SMS حسب الحالة
  buildSmsMessage(parcel, status) {
    const replaceTags = (template) => {
      const maxLen = this.settings.smsContentLength || 10;
      const content = (parcel.content || "").substring(0, maxLen);
      return template
        .replace(/\{اسم_المستلم\}/g, parcel.receiver || "")
        .replace(/\{رقم_التتبع\}/g, parcel.tracking || "")
        .replace(/\{المبلغ\}/g, parcel.amount || "")
        .replace(/\{المحتوى\}/g, content)
        .replace(/\{البلدية\}/g, parcel.municipality || "")
        .replace(/\{الولاية\}/g, parcel.wilaya || "")
        .replace(/\{اسم_المرسل\}/g, parcel.sender || "");
    };

    if (status === "رقم خاطئ") {
      return replaceTags(this.settings.smsWrongNumberTemplate);
    }
    return replaceTags(this.settings.smsStatusTemplate);
  },

  // هل الرسالة موجهة للمرسل؟
  isSenderSms() {
    return this.statusSmsConfirmStatus === "رقم خاطئ";
  },

  // تأكيد تغيير الحالة مع SMS
  confirmStatusChangeWithSms() {
    if (!this.statusSmsConfirmParcel) return;

    const parcel = this.statusSmsConfirmParcel;
    const newStatus = this.statusSmsConfirmStatus;

    if (newStatus === "تم التسليم") this.closeStatusSmsConfirm();
    this.setParcelStatus(parcel, newStatus, (liveParcel) => {
      // العمل على الكائن الحي حتى لا تضيع أعلام الرسائل إن استُبدل المرجع
      const target = liveParcel || parcel;
      // إنشاء رسالة SMS بعد اعتماد الحالة
      const message = this.buildSmsMessage(target, newStatus);

      // تحديد رقم الهاتف: للمرسل أو للمستلم
      const phone =
        newStatus === "رقم خاطئ" ? target.senderPhone || "" : target.phone || "";

      if (newStatus === "رقم خاطئ") {
        target.senderSmsSent = true;
      } else {
        target.smsSent = true;
      }
      this.markParcelDirty(target);
      this.saveData();
      window.location.href = `sms:${phone}?body=${encodeURIComponent(message)}`;

      this.closeStatusSmsConfirm();
    });
  },

  // تأكيد تغيير الحالة بدون SMS
  confirmStatusChangeOnly() {
    if (!this.statusSmsConfirmParcel) return;

    this.setParcelStatus(this.statusSmsConfirmParcel, this.statusSmsConfirmStatus);
    this.closeStatusSmsConfirm();
  },

  // إغلاق نافذة التأكيد
  closeStatusSmsConfirm() {
    this.showStatusSmsConfirm = false;
    this.statusSmsConfirmParcel = null;
    this.statusSmsConfirmStatus = null;
  },

  // ========== Parcel Management ==========
  toggleExpand(id) {
    this.parcels.forEach((p) => {
      if (p.id !== id && p.expanded) {
        p.expanded = false;
        if (this.activeListeningId === p.id && this.recognition) {
          this.recognition.stop();
          this.activeListeningId = null;
        }
      }
    });
    const p = this.parcels.find((x) => x.id === id);
    if (p) {
      p.expanded = !p.expanded;
      if (!p.expanded && this.activeListeningId === id && this.recognition) {
        this.recognition.stop();
        this.activeListeningId = null;
      }
    }
  },

  deleteParcel(id) {
    this.deleteConfirmId = id;
    this.showDeleteConfirm = true;
  },

  confirmDelete() {
    if (this.deleteConfirmId) {
      const _dp = this.parcels.find((p) => p.id === this.deleteConfirmId);
      if (_dp) this.markParcelDirty(_dp);
      this.parcels = this.parcels.filter((p) => p.id !== this.deleteConfirmId);
      this.saveData([this.deleteConfirmId]);
      this.detectDuplicates();
      this.pruneParcelArchiveCacheToActive().catch((error) => {
        console.error("تعذر تنظيف سجل الطرد المحذوف من الذاكرة المحلية:", error);
        this.showToast(this.t("customer_history.cache_cleanup_failed"), "warning");
      });
    }
    this.showDeleteConfirm = false;
    this.deleteConfirmId = null;
    // إعادة تهيئة Sortable بعد الحذف
    this.$nextTick(() => {
      this.initSortable();
    });
  },

  // ========== Quick Add Second Phone ==========
  // فتح نافذة سريعة لإضافة رقم ثاني من البطاقة مباشرة
  openQuickPhone2(parcel) {
    if (!parcel) return;
    this.quickPhone2Parcel = parcel;
    this.quickPhone2Value = "";
    this.showQuickPhone2Modal = true;
    this.$nextTick(() => {
      const input = this.$refs.quickPhone2Input;
      if (input && typeof input.focus === "function") input.focus();
    });
  },

  closeQuickPhone2() {
    this.showQuickPhone2Modal = false;
    this.quickPhone2Parcel = null;
    this.quickPhone2Value = "";
  },

  // تنظيف الرقم داخل النافذة السريعة (نفس منطق نافذة التعديل)
  cleanQuickPhone2() {
    const cleaned = this.cleanPhoneNumberString(this.quickPhone2Value || "");
    if (cleaned) {
      this.quickPhone2Value = cleaned;
      this.showToast(this.t("msg.phone_cleaned"), "success");
    } else {
      this.showToast(this.t("msg.phone_format_failed"), "error");
    }
  },

  // حفظ الرقم الثاني في الطرد مباشرة (بدون فتح نافذة التعديل الكاملة)
  saveQuickPhone2() {
    const parcel = this.quickPhone2Parcel;
    if (!parcel) return;
    const value = (this.quickPhone2Value || "").trim();
    if (!value) {
      this.closeQuickPhone2();
      return;
    }
    const previousPhoneSignature = this.getParcelArchivePhoneSignature(parcel);
    parcel.phone2 = value;
    this.markParcelDirty(parcel);
    this.saveData();
    this.detectDuplicates();
    if (previousPhoneSignature !== this.getParcelArchivePhoneSignature(parcel)) {
      this.queueArchiveCacheWarmup([parcel]);
    }
    this.showToast(this.t("quick_phone.saved"), "success");
    this.closeQuickPhone2();
  },

  // ========== Edit Parcel Methods ==========
  openEditModal(parcel) {
    this.smartTagSortingPaused = true;
    this.editParcelId = parcel.id;
    this.editParcel = {
      receiver: parcel.receiver || "",
      address: parcel.address || "",
      municipality: parcel.municipality || "",
      wilaya: parcel.wilaya || "",
      phone: parcel.phone || "",
      phone2: parcel.phone2 || "",
      amount: parcel.amount || "",
      newMunicipality: "",
    };
    this.showEditModal = true;
  },

  selectEditMunicipality(muni) {
    this.editParcel.municipality = muni;
    this.showEditMunicipalityList = false;
  },

  saveEditParcel() {
    const parcel = this.parcels.find((p) => p.id === this.editParcelId);
    if (parcel) {
      // إذا تغير المبلغ، اطلب تأكيد المستخدم قبل التحديث
      const oldAmount = parcel.amount || "";
      const newAmount = this.editParcel.amount || "";
      if ((oldAmount + "") !== (newAmount + "")) {
        this.pendingPriceChange = { parcelId: this.editParcelId, old: oldAmount, new: newAmount };
        this.showPriceConfirmModal = true;
        return; // ننتظر تأكيد المستخدم
      }

      const previousPhoneSignature = this.getParcelArchivePhoneSignature(parcel);
      parcel.receiver = this.editParcel.receiver;
      parcel.address = this.editParcel.address;
      // إذا اختار إضافة بلدية جديدة
      if (this.editParcel.municipality === "__new__") {
        parcel.municipality = this.editParcel.newMunicipality || "";
      } else {
        parcel.municipality = this.editParcel.municipality;
      }
      parcel.wilaya = this.editParcel.wilaya;
      parcel.phone = this.editParcel.phone;
      parcel.phone2 = this.editParcel.phone2;
      this.markParcelDirty(parcel);
      this.saveData();
      this.detectDuplicates();
      if (previousPhoneSignature !== this.getParcelArchivePhoneSignature(parcel)) {
        this.queueArchiveCacheWarmup([parcel]);
      }
    }
    this.showEditModal = false;
    this.editParcel = null;
    this.editParcelId = null;
    this.resumeSmartTagSorting();
    this.scrollParcelIntoView(parcel.id);
    // إعادة تهيئة Sortable بعد التعديل
    this.$nextTick(() => {
      this.initSortable();
    });
  },

  // تأكيد تغيير السعر: يطبق التعديل ويغلق النوافذ
  confirmPriceChange() {
    if (!this.pendingPriceChange) return;
    const parcel = this.parcels.find((p) => p.id === this.pendingPriceChange.parcelId);
    if (parcel && this.editParcel) {
      const previousPhoneSignature = this.getParcelArchivePhoneSignature(parcel);
      // نطبق كل التعديلات بما في ذلك المبلغ الجديد
      parcel.receiver = this.editParcel.receiver;
      parcel.address = this.editParcel.address;
      if (this.editParcel.municipality === "__new__") {
        parcel.municipality = this.editParcel.newMunicipality || "";
      } else {
        parcel.municipality = this.editParcel.municipality;
      }
      parcel.wilaya = this.editParcel.wilaya;
      parcel.phone = this.editParcel.phone;
      parcel.phone2 = this.editParcel.phone2;
      parcel.amount = this.pendingPriceChange.new;

      this.markParcelDirty(parcel);
      this.saveData();
      this.detectDuplicates();
      if (previousPhoneSignature !== this.getParcelArchivePhoneSignature(parcel)) {
        this.queueArchiveCacheWarmup([parcel]);
      }
    }
    this.showPriceConfirmModal = false;
    this.pendingPriceChange = null;
    this.closeEditModal(parcel.id);
    this.scrollParcelIntoView(parcel.id);
    // إعادة تهيئة Sortable بعد التعديل
    this.$nextTick(() => {
      this.initSortable();
    });
  },

  closeEditModal(parcelId = null) {
    this.showEditModal = false;
    this.editParcel = null;
    this.editParcelId = null;
    this.smartTagSortingPaused = false;
    this.showPriceConfirmModal = false;
    this.pendingPriceChange = null;
    if (parcelId) this.scrollParcelIntoView(parcelId);
  },

  // إلغاء تغيير السعر
  cancelPriceChange() {
    this.showPriceConfirmModal = false;
    this.pendingPriceChange = null;
    // اترك نافذة التعديل مفتوحة حتى يتمكن المستخدم من التعديل أو الإلغاء
  },



  editMunicipalitySuggestions() {
    const munis = this.uniqueMunicipalities();
    const search = (this.editParcel?.municipality || "").toLowerCase();
    if (!search) return munis;
    return munis.filter((m) => m.toLowerCase().includes(search));
  },

  async addManualParcel() {
    this.parcels.forEach((p) => (p.expanded = false));
    const newP = {
      id: Date.now(),
      ...this.newParcel,
      location: this.normalizeLocation(this.newParcel.location),
      status: "دون إجراء",
      expanded: true,
      isUpdated: false,
      history: null,
      insertedAt: this._nowTimestamp(),
      updatedAt: new Date().toISOString(),
      _localUpdatedAt: Date.now(),
    };
    this.parcels.unshift(newP);
    this.reassignParcelSortOrder();
    this.markParcelDirty(newP);
    this.saveData();
    this.detectDuplicates();
    this.showAddModal = false;
    this.showPhone2Field = false;
    this.showSenderFields = false;
    this.newParcel = {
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
      location: this.createEmptyLocation(),
    };
    try {
      await this.cacheArchiveHistoryForParcels([newP]);
    } catch (error) {
      console.error("تعذر تحميل سجل الأرشيف المرتبط بالطرد الجديد:", error);
      this.showToast(this.t("customer_history.cache_refresh_failed"), "warning");
    }
    // إعادة تهيئة Sortable بعد إضافة طرد جديد
    this.$nextTick(() => {
      this.initSortable();
    });
  },

  clearAllData() {
    this.showClearDataConfirm = true;
  },

  confirmClearAllData() {
    // حذف فقط الطرود الظاهرة (المفلترة)
    const visibleIds = new Set(this.filteredParcels.map(p => p.id));
    // ترقيم الطرود المزالة كمحذوفة حتى تُحذف من السحابة عند المزامنة
    this.parcels.forEach((p) => {
      if (visibleIds.has(p.id)) this.markParcelDirty(p);
    });
    this.parcels = this.parcels.filter(p => !visibleIds.has(p.id));
    
    // حفظ البيانات دون حذف الأرشيف والإعدادات
    this.saveData();
    this.pruneParcelArchiveCacheToActive().catch((error) => {
      console.error("تعذر تنظيف سجلات الطرود المحذوفة من الذاكرة المحلية:", error);
      this.showToast(this.t("customer_history.cache_cleanup_failed"), "warning");
    });
    this.showClearDataConfirm = false;

    // إعادة تهيئة Sortable بعد الحذف
    this.$nextTick(() => {
      this.initSortable();
    });
  },

  resetSmsTemplate() {
    this.settings.smsTemplate =
      "مرحبًا {اسم_المستلم}،\nمعكم خدمة التوصيل.\nطلبيتكم برقم التتبع {رقم_التتبع} جاهزة للاستلام.\nثمن الطرد مع التوصيل: {المبلغ} دج.\nشكرًا لكم!";
    this.saveSettings();
  },

  resetWhatsappTemplate() {
    this.settings.whatsappTemplate =
      "مرحبًا {اسم_المستلم}،\nأود متابعة طلبيتكم رقم {رقم_التتبع}.\nيسعدنا التواصل معكم بشأن الطلب.\nشكراً لكم!";
    this.saveSettings();
  },

  // ========== Formatting & Utilities ==========
  formatCurrency(value) {
    // نستخدم التنسيق الفرنسي-الجزائري للحصول على الترتيب المطلوب (رقم ثم مسافة ثم رمز العملة)
    const formatted = new Intl.NumberFormat("fr-DZ", {
      style: "currency",
      currency: "DZD",
      maximumFractionDigits: 0,
    }).format(value);

    // استبدال رمز العملة (الموجود في آخر السلسلة) برمز العملة المترجَم
    // نستخدم تعبير نمطي للبحث عن أي حروف غير أرقام في نهاية السلسلة واستبدالها
    const symbol = this.t ? this.t("common.dzd") : "دج";
    return formatted.replace(/\D+$/, " " + symbol);
  },

  formatPhoneForWa(phone) {
    if (!phone) return "";
    return phone.toString().replace(/\D/g, "").replace(/^0/, "");
  },

  // ========== External Actions ==========
  callPhone(phone) {
    window.location.href = `tel:${phone}`;
  },

  openYalidine(tracking, parcel) {
    // البطاقة متعددة القطع تُفتح بكود المجموعة الموحّد (CMP-...)
    let realTracking = parcel && parcel.isMultiPiece ? (parcel.tracking || tracking) : tracking;
    if (!realTracking) return;
    // منصة ياليدين حساسة لحالة الأحرف: البادئة قبل الشرطة تُقرأ بأحرف صغيرة
    // ("cmp-..." وليس "CMP-..."، وهكذا لأي بادئة أخرى) — نضبطها قبل فتح الرابط
    realTracking = String(realTracking);
    const dashIndex = realTracking.indexOf('-');
    if (dashIndex > 0) {
      realTracking = realTracking.slice(0, dashIndex).toLowerCase() + realTracking.slice(dashIndex);
    }
    const url = `https://yalidine.app/app/livraison/livrer_un_colis.php?tracking=${realTracking}`;
    const popup = window.open(url, "_blank");
    if (!popup) {
      window.location.href = url;
    }
  },

  // ========== Multi-Piece Modal (الطرود متعددة القطع) ==========
  openMultiPieceModal(parcel) {
    if (!parcel) return;
    this.multiPieceModalParcel = parcel;
    this.showMultiPieceModal = true;
  },

  closeMultiPieceModal() {
    this.showMultiPieceModal = false;
    this.multiPieceModalParcel = null;
  },

  copyAllSubTrackings() {
    if (!this.multiPieceModalParcel || !Array.isArray(this.multiPieceModalParcel.subTrackings)) return;
    const text = this.multiPieceModalParcel.subTrackings
      .map((s) => s.tracking)
      .filter(Boolean)
      .join("\n");
    if (text) this.copyTracking(text);
  },

  isStatusActionEnabled(statusName) {
    if (!this.settings.statusActionEnabled) {
      this.settings.statusActionEnabled = {};
    }
    if (typeof this.settings.statusActionEnabled[statusName] === "undefined") {
      this.settings.statusActionEnabled[statusName] = true;
    }
    return this.settings.statusActionEnabled[statusName];
  },

  toggleStatusActionEnabled(statusName, enabled) {
    if (!this.settings.statusActionEnabled) {
      this.settings.statusActionEnabled = {};
    }
    this.settings.statusActionEnabled[statusName] = enabled;
    this.saveSettings();
  },

  getSmsTemplateMessage(parcel, template) {
    const message =
      template ||
      "مرحبًا {اسم_المستلم}،\nطلبيتكم برقم {رقم_التتبع} جاهزة.\nالمبلغ: {المبلغ} دج.";
    const maxLen = this.settings.smsContentLength || 10;
    const content = (parcel.content || "").substring(0, maxLen);
    return message
      .replace(/\{المبلغ\}/g, parcel.amount || "0")
      .replace(/\{المحتوى\}/g, content)
      .replace(/\{اسم_المستلم\}/g, parcel.receiver || "")
      .replace(/\{رقم_التتبع\}/g, parcel.tracking || "")
      .replace(/\{البلدية\}/g, parcel.municipality || "")
      .replace(/\{الولاية\}/g, parcel.wilaya || "")
      .replace(/\{اسم_المرسل\}/g, parcel.sender || "");
  },

  getSmsLink(parcel) {
    const message = this.getSmsTemplateMessage(parcel, this.settings.smsTemplate);
    const phones = parcel.phone2
      ? `${parcel.phone},${parcel.phone2}`
      : parcel.phone;
    return `sms:${phones}?body=${encodeURIComponent(message)}`;
  },

  getWhatsAppUrl(parcel, withText = false) {
    if (!parcel || !parcel.phone) return "";
    const phone = this.formatPhoneForWa(parcel.phone);
    if (!phone) return "";
    const base = `https://wa.me/213${phone}`;
    if (!withText) return base;
    const message = this.getSmsTemplateMessage(
      parcel,
      this.settings.whatsappTemplate || this.settings.smsTemplate,
    );
    return `${base}?text=${encodeURIComponent(message)}`;
  },

  focusWhatsApp(parcel) {
    if (this._lastWhatsAppOpenAt && Date.now() - this._lastWhatsAppOpenAt < 1500) return;
    const url = this.getWhatsAppUrl(parcel, false);
    if (!url) return;
    this._lastWhatsAppOpenAt = Date.now();
    window.open(url, "_blank");
  },

  focusWhatsAppWithText(parcel) {
    if (this._lastWhatsAppOpenAt && Date.now() - this._lastWhatsAppOpenAt < 1500) return;
    const url = this.getWhatsAppUrl(parcel, true);
    if (!url) return;
    this._lastWhatsAppOpenAt = Date.now();
    window.open(url, "_blank");
  },

  startWhatsappLongPress(parcel) {
    this.clearWhatsappLongPressTimer();
    this.whatsappLongPressTriggered = false;
    this.whatsappLongPressTimer = setTimeout(() => {
      this.whatsappLongPressTriggered = true;
      this.focusWhatsAppWithText(parcel);
    }, 650);
  },

  handleWhatsappPointerUp(parcel) {
    this.clearWhatsappLongPressTimer();
    if (this.whatsappLongPressTriggered) {
      this.whatsappLongPressTriggered = false;
      return;
    }
    this.focusWhatsApp(parcel);
  },

  clearWhatsappLongPressTimer() {
    if (this.whatsappLongPressTimer) {
      clearTimeout(this.whatsappLongPressTimer);
      this.whatsappLongPressTimer = null;
    }
  },

  sendSmsAndMark(parcel) {
    parcel.smsSent = true;
    this.markParcelDirty(parcel);
    this.saveData();
    window.location.href = this.getSmsLink(parcel);
  },

  // ========== Bulk SMS ==========
  openBulkSmsModal() {
    this.bulkSmsFilter = "all";
    this.bulkSmsStatusFilter = "";
    this.bulkSmsTagFilter = "";
    this.bulkSmsMunicipalityFilter = "";
    this.bulkSmsQueue = [];
    this.bulkSmsIndex = 0;
    this.bulkSmsSending = false;
    this.showBulkSmsModal = true;
  },

  getBulkSmsRecipients() {
    let list = this.parcels;
    if (this.bulkSmsFilter === "status" && this.bulkSmsStatusFilter) {
      list = list.filter((p) => p.status === this.bulkSmsStatusFilter);
    } else if (this.bulkSmsFilter === "tag" && this.bulkSmsTagFilter) {
      list = list.filter((p) => p.tag === this.bulkSmsTagFilter);
    } else if (
      this.bulkSmsFilter === "municipality" &&
      this.bulkSmsMunicipalityFilter
    ) {
      list = list.filter(
        (p) => p.municipality === this.bulkSmsMunicipalityFilter,
      );
    } else if (this.bulkSmsFilter === "favorite") {
      list = list.filter((p) => this.isFavoriteParcel(p));
    } else if (this.bulkSmsFilter === "filtered") {
      list = this.filteredParcels;
    }
    return list.filter((p) => p.phone);
  },

  startBulkSms() {
    const recipients = this.getBulkSmsRecipients();
    if (recipients.length === 0) return;
    this.bulkSmsQueue = [...recipients];
    this.bulkSmsIndex = 0;
    this.bulkSmsSending = true;
  },

  bulkSmsSendAndNext() {
    const parcel = this.bulkSmsQueue[this.bulkSmsIndex];
    if (parcel) {
      const real = this.parcels.find((p) => p.id === parcel.id);
      if (real) {
        real.smsSent = true;
        this.markParcelDirty(real);
        this.saveData();
      }
    }
    setTimeout(() => {
      if (this.bulkSmsIndex < this.bulkSmsQueue.length - 1) {
        this.bulkSmsIndex++;
      } else {
        this.bulkSmsSending = false;
        this.showBulkSmsModal = false;
      }
    }, 500);
  },

  bulkSmsSkip() {
    if (this.bulkSmsIndex < this.bulkSmsQueue.length - 1) {
      this.bulkSmsIndex++;
    } else {
      this.bulkSmsSending = false;
      this.showBulkSmsModal = false;
    }
  },

  // ========== Speech Recognition ==========
  initSpeech() {
    if ("webkitSpeechRecognition" in window || "SpeechRecognition" in window) {
      const SpeechRecognition =
        window.SpeechRecognition || window.webkitSpeechRecognition;
      this.recognition = new SpeechRecognition();
      this.recognition.lang = "ar-DZ";
      this.recognition.continuous = false;
      this.recognition.interimResults = false;
      this.recognition.onresult = (event) => {
        const transcript = event.results[0][0].transcript;
        const parcel = this.parcels.find(
          (p) => p.id === this.activeListeningId,
        );
        if (parcel) {
          parcel.notes = parcel.notes
            ? parcel.notes + " " + transcript
            : transcript;
    
          this.markParcelDirty(parcel);
          this.saveData();
        }
        this.activeListeningId = null;
      };
      this.recognition.onstart = () => {
        this.micConnected = true;
      };
      this.recognition.onend = () => {
        this.activeListeningId = null;
        this.micConnected = false;
      };
      this.recognition.onerror = (event) => {
        console.error("Speech error", event.error);
        this.micConnected = false;
        this.activeListeningId = null;
        const isConnectivityError = ['network', 'audio-capture', 'service-not-allowed'].includes(event.error);
        if (isConnectivityError) {
          this.showToast(this.t('msg.voice_service_failed'), 'error');
        }
      };
    } else {
      alert(this.t("msg.voice_unsupported"));
    }
  },

  toggleSpeech(parcel) {
    if (!this.recognition) {
      this.initSpeech();
      if (!this.recognition) return;
    }
    if (this.activeListeningId === parcel.id) {
      this.recognition.stop();
      this.activeListeningId = null;
    } else {
      if (this.activeListeningId) this.recognition.stop();
      this.activeListeningId = parcel.id;
      this.recognition.start();
    }
  },

  // ========== Voice Search ==========
  startVoiceSearch() {
    if (!('webkitSpeechRecognition' in window || 'SpeechRecognition' in window)) {
      this.showToast(this.t('msg.voice_search_unsupported'), 'error');
      return;
    }
    if (this.voiceSearchActive) {
      this._voiceSearchRec.stop();
      this.voiceSearchActive = false;
      return;
    }
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    this._voiceSearchRec = new SpeechRecognition();
    this._voiceSearchRec.lang = 'ar-DZ';
    this._voiceSearchRec.continuous = false;
    this._voiceSearchRec.interimResults = false;
    this.voiceSearchActive = true;
    this._voiceSearchRec.onresult = (event) => {
      this.filters.search = event.results[0][0].transcript;
      this.voiceSearchActive = false;
      this.micConnected = false;
    };
    this._voiceSearchRec.onstart = () => {
      this.micConnected = true;
    };
    this._voiceSearchRec.onend = () => {
      this.voiceSearchActive = false;
      this.micConnected = false;
    };
    this._voiceSearchRec.onerror = (event) => {
      console.error("Voice search speech error", event.error);
      this.voiceSearchActive = false;
      this.micConnected = false;
      const isConnectivityError = ['network', 'audio-capture', 'service-not-allowed'].includes(event.error);
      if (isConnectivityError) {
        this.showToast(this.t('msg.voice_service_failed'), 'error');
      }
    };
    this._voiceSearchRec.start();
  },

  // ========== Computed Properties ==========
  uniqueMunicipalities() {
    const munis = new Set(
      this.parcels.map((p) => (p.municipality || "").trim()).filter((m) => m),
    );
    return Array.from(munis).sort();
  },

  hasActiveFilters() {
    const hasStatusFilter = Array.isArray(this.filters.status)
      ? this.filters.status.length > 0
      : Boolean(this.filters.status);
    return Boolean(
      this.filters.search ||
      this.filters.municipality ||
      hasStatusFilter ||
      this.filters.tag ||
      this.filters.favorite
    );
  },

  visibleStatusFilters() {
    const contextParcels = this.parcels.filter((p) => {
      const query = this.filters.search.toLowerCase();
      const matchesSearch =
        !query ||
        (p.receiver && p.receiver.toLowerCase().includes(query)) ||
        (p.phone && p.phone.includes(query)) ||
        (p.phone2 && p.phone2.includes(query)) ||
        (p.tracking && p.tracking.toLowerCase().includes(query)) ||
        (p.notes && p.notes.toLowerCase().includes(query)) ||
        this.getLocationSearchText(p).includes(query) ||
        this.getSubTrackingSearchText(p).includes(query);
      const matchesMuni =
        !this.filters.municipality ||
        p.municipality === this.filters.municipality;
      const matchesTag = !this.filters.tag || p.tag === this.filters.tag;
      const matchesFav = !this.filters.favorite || this.isFavoriteParcel(p);
      return matchesSearch && matchesMuni && matchesTag && matchesFav;
    });
    return this.allStatuses
      .map((status) => ({
        ...status,
        count: contextParcels.filter((p) => p.status === status.name).length,
      }))
      .filter((s) => s.count > 0);
  },

  filteredParcels() {
    const directQuery = String(this.directSearch || "").trim().toLowerCase();
    const isDirectSearch = Boolean(directQuery);
    const query = (isDirectSearch ? directQuery : this.filters.search).toLowerCase();
    const selectedStatuses = Array.isArray(this.filters.status)
      ? this.filters.status
      : this.filters.status
        ? [this.filters.status]
        : [];
    const list = this.parcels.filter((p) => {
      const matchesSearch =
        !query ||
        (p.receiver && p.receiver.toLowerCase().includes(query)) ||
        (p.phone && p.phone.includes(query)) ||
        (p.phone2 && p.phone2.includes(query)) ||
        (p.tracking && p.tracking.toLowerCase().includes(query)) ||
        (p.notes && p.notes.toLowerCase().includes(query)) ||
        this.getLocationSearchText(p).includes(query) ||
        this.getSubTrackingSearchText(p).includes(query);
      const matchesMuni =
        !this.filters.municipality || p.municipality === this.filters.municipality;
      const matchesStatus =
        selectedStatuses.length === 0 || selectedStatuses.includes(p.status);
      const matchesTag = !this.filters.tag || p.tag === this.filters.tag;
      const matchesFav = !this.filters.favorite || this.isFavoriteParcel(p);
      if (isDirectSearch) return matchesSearch;
      return matchesSearch && matchesMuni && matchesStatus && matchesTag && matchesFav;
    });

    const order = Array.isArray(this.settings.tagOrder) && this.settings.tagOrder.length > 0
      ? this.settings.tagOrder
      : this.settings.tags || [];

    if (!this.smartTagSortingPaused && this.settings.smartTagSortingEnabled && order.length > 0) {
      // فهرس واحد مبني مرة واحدة بدل indexOf داخل المقارنة
      // (كانت O(n·log n·m) مع عدد التمييزات m → الآن O(n))
      const rank = new Map();
      order.forEach((tag, idx) => {
        if (tag && !rank.has(tag)) rank.set(tag, idx);
      });
      const unknownRank = rank.size;
      return [...list].sort((a, b) => {
        const indexA = a.tag && rank.has(a.tag) ? rank.get(a.tag) : unknownRank;
        const indexB = b.tag && rank.has(b.tag) ? rank.get(b.tag) : unknownRank;
        return indexA - indexB;
      });
    }

    return list;
  },

  totalCash() {
    return this.parcels
      .filter((p) => p.status === "تم التسليم")
      .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  },

  remainingCount() {
    return this.parcels.filter(
      (p) => !["تم التسليم", "إلغاء الطلبية", "استرجاع"].includes(p.status),
    ).length;
  },

  getStatsForSettings() {
    const total = this.parcels.length;
    const delivered = this.parcels.filter((p) => p.status === "تم التسليم").length;
    const cancelled = this.parcels.filter((p) => p.status === "إلغاء الطلبية").length;
    const remaining = this.parcels.filter((p) => !["تم التسليم", "إلغاء الطلبية", "استرجاع"].includes(p.status)).length;
    return { total, delivered, cancelled, remaining };
  },

  // ========== Notifications & Reminders ==========
  initNotifications() {
    this.loadNotificationsData();
    this.checkNotifications();
    this.notificationCheckInterval = setInterval(() => {
      this.checkNotifications();
    }, 30000);

    // إعادة التحقق عند العودة للتطبيق (بعد قفل الشاشة أو التبديل)
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        this.checkNotifications();
      }
    });

    if ("Notification" in window && Notification.permission === "default") {
      Notification.requestPermission();
    }

  },

  loadNotificationsData() {
    const saved = localStorage.getItem("swipex_notifications");
    if (saved) {
      try {
        const data = JSON.parse(saved);
        this.notifications = data.notifications || [];
        // توحيد شكل المهام (ترحيل تلقائي من الشكل القديم عند أول تحميل)
        this.tasks = (window.taskStore ? window.taskStore.normalizeList(data.tasks || []) : (data.tasks || []));
      } catch (e) {
        console.error("خطأ في تحميل الإشعارات:", e);
      }
    }
  },

  saveNotificationsData() {
    localStorage.setItem(
      "swipex_notifications",
      JSON.stringify({
        notifications: this.notifications,
        tasks: this.tasks,
      }),
    );
    if (firestoreSync.isAvailable()) {
      firestoreSync.saveTasks(this.tasks);
    }
  },

  checkNotifications() {
    const now = new Date();
    const currentTime =
      now.getHours().toString().padStart(2, "0") +
      ":" +
      now.getMinutes().toString().padStart(2, "0");
    const taskReminderParcelIds = this.getTaskReminderParcelIds();

    this.parcels.forEach((parcel) => {
      // التذكيرات التي أنشأها زر الساعة أصبحت مهام، فالمهمة هي التي تُطلق الإشعار
      if (
        parcel.reminderTime &&
        parcel.reminderTime === currentTime &&
        !parcel.reminderTriggered &&
        !taskReminderParcelIds.has(parcel.id)
      ) {
        const message = parcel.notes || this.t("notifications.default_reminder");
        const fullMessage = `${parcel.receiver || ""}\n${message}`;

        this.addNotification({
          type: "reminder",
          title: this.t("notifications.reminder_note_title"),
          message: fullMessage,
          parcelId: parcel.id,
          tracking: parcel.tracking,
          time: now.toISOString(),
        });
        parcel.reminderTriggered = true;
        this.saveData();
        this.showBrowserNotification(this.t("notifications.reminder_title"), fullMessage, parcel.tracking);

        // إرسال إشعار للـ Service Worker
        this.sendPushNotification(this.t("notifications.reminder_title"), fullMessage, parcel.tracking);
      }
    });

    // تذكير المهام: يعتمد على dueTime في الشكل الجديد ( reminderTime للبيانات القديمة)
    this.tasks.forEach((task) => {
      const reminderTime = task.dueTime || task.reminderTime;
      if (
        task.status !== "deleted" &&
        reminderTime &&
        reminderTime === currentTime &&
        !task.triggered
      ) {
        const taskText = task.title || this.t("notifications.task_fallback");
        this.addNotification({
          type: "task",
          title: this.t("notifications.task_title"),
          message: taskText,
          taskId: task.id,
          tracking: task.tracking || "",
          time: now.toISOString(),
        });
        task.triggered = true;
        this.saveNotificationsData();
        this.showBrowserNotification(this.t("notifications.task_fallback"), taskText);

        // إرسال إشعار للـ Service Worker
        this.sendPushNotification(this.t("notifications.task_fallback"), taskText);
      }
    });

  },

  getTaskReminderParcelIds() {
    const parcelIds = new Set();
    (this.tasks || []).forEach((task) => {
      if (task.parcelId != null && (task.dueTime || task.reminderTime)) {
        parcelIds.add(task.parcelId);
      }
    });
    return parcelIds;
  },

  buildReminderSchedule() {
    const taskReminderParcelIds = this.getTaskReminderParcelIds();
    const reminders = [];
    (this.parcels || []).forEach((parcel) => {
      if (
        parcel.reminderTime &&
        !parcel.reminderTriggered &&
        !taskReminderParcelIds.has(parcel.id)
      ) {
        reminders.push({
          type: "parcel",
          id: parcel.id,
          tracking: parcel.tracking,
          receiver: parcel.receiver,
          notes: parcel.notes,
          time: parcel.reminderTime,
        });
      }
    });
    (this.tasks || []).forEach((task) => {
      const reminderTime = task.dueTime || task.reminderTime;
      if (task.status !== "deleted" && reminderTime && !task.triggered) {
        reminders.push({
          type: "task",
          id: task.id,
          description: task.title || this.t("notifications.task_fallback"),
          time: reminderTime,
        });
      }
    });
    return reminders;
  },

  scheduleReminderSync() {
    if (!("serviceWorker" in navigator)) return;
    if (this._reminderSyncTimer) clearTimeout(this._reminderSyncTimer);
    this._reminderSyncTimer = setTimeout(() => {
      this._reminderSyncTimer = null;
      this.syncRemindersToSW(this.reminderSchedule);
    }, 200);
  },

  sendPushNotification(title, body, tracking = "") {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.ready.then((reg) => {
        reg.showNotification("SwiPex - " + title, {
          body: tracking ? `📦 ${tracking}\n${body}` : body,
          icon: "assets/icons/icon-192.png",
          badge: "assets/icons/icon-192.png",
          tag: "swipex-notif-" + Date.now(),
          requireInteraction: true,
          vibrate: [200, 100, 200, 100, 200],
          data: { tracking },
        });
      });
    }
  },

  syncRemindersToSW(reminders) {
    if (!("serviceWorker" in navigator)) return;
    const schedule = Array.isArray(reminders) ? reminders : this.buildReminderSchedule();
    const signature = JSON.stringify(schedule);
    if (signature === this._reminderSyncSignature) return;
    this._reminderSyncSignature = signature;

    navigator.serviceWorker.ready.then((reg) => {
      if (reg.active) {
        reg.active.postMessage({ type: "SYNC_REMINDERS", reminders: schedule });
      }
    });
  },

  showBrowserNotification(title, body, tracking = "") {
    // تشغيل صوت الإشعار
    this.playNotificationSound();

    if ("Notification" in window && Notification.permission === "granted") {
      const notifBody = tracking ? `📦 ${tracking}\n${body}` : body;
      const notification = new Notification("SwiPex - " + title, {
        body: notifBody,
        icon: "assets/icons/icon-192.png",
        badge: "assets/icons/icon-192.png",
        tag: "swipex-reminder-" + Date.now(),
        requireInteraction: true,
        vibrate: [200, 100, 200],
      });

      notification.onclick = () => {
        window.focus();
        if (tracking) {
          this.filters.search = tracking;
          this.filters.municipality = "";
          this.filters.status = "";
        }
        notification.close();
      };
    }
  },

  playNotificationSound() {
    try {
      const audio = new Audio(
        "data:audio/mp3;base64,SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjU4Ljc2LjEwMAAAAAAAAAAAAAAA//tQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWGluZwAAAA8AAAACAAABhgC7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7//////////////////////////////////////////////////////////////////8AAAAATGF2YzU4LjEzAAAAAAAAAAAAAAAAJAAAAAAAAAAAAYYNvfEhAAAAAAD/+9DEAAAIAAaQdAAAgSgptv8xgAB8AwBn/8EIIDAMf/BCCAYMB//ggggMGB//4IQQDh8Hw+H8uD4fh/8H4f/y4Pn/+XB8/h///5cPz+H/8uf/5d//l3//y7/ygf/5cIgoGH/BgwY8IQvCgGCEL3/BC94MePCC97whvCEL/BC//whC973hC/4MH/CC/4MeDB/4QQv/8uHw+H8v//+sLh+H4fz//y4fD5///8u//y5///y7//Lg+H4f/5f/y4fn8v/+AAAAAC0nJycnJycnJycAAAAALScnJycnJycnJwAAAAAupycnJycnJycnJwAAAAC6nJycnJycnJycnAALqcnJycnJycnJycA//tQxBOAAADSAAAAAAAAANIAAAAAS6nJycnJycnJycnJwAC6nJycnJycnJycnAAAAAupycnJycnJycnJycAAAAAtJycnJycnJycnJwAAAAAC0nJycnJycnJycAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA//tQxDqAAADSAAAAAAAAANIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      );
      audio.volume = 0.5;
      audio.play().catch(() => {});
    } catch (e) {
      console.log("Could not play notification sound");
    }
  },

  addNotification(notification) {
    notification.id = Date.now();
    notification.read = false;
    this.notifications.unshift(notification);
    this.saveNotificationsData();
  },

  markNotificationRead(id) {
    const notif = this.notifications.find((n) => n.id === id);
    if (notif) {
      notif.read = true;
      this.saveNotificationsData();
    }
  },

  goToNotificationParcel(notif) {
    this.markNotificationRead(notif.id);
    this.showNotificationsPanel = false;
    this.showNotificationHistory = false;

    // تذكير بمهمة ⇒ افتح صفحة المهام وهي معروضة على تلك المهمة وحدها
    if (notif.type === "task" && notif.taskId != null) {
      if (typeof this.focusTaskById === "function") {
        this.focusTaskById(notif.taskId);
      }
      if (typeof this.navigate === "function") this.navigate("tasks.html");
      return;
    }

    if (notif.tracking) {
      this.filters.search = notif.tracking;
      this.filters.municipality = "";
      this.filters.status = "";
    }
  },

  deleteNotification(id) {
    this.notifications = this.notifications.filter((n) => n.id !== id);
    this.saveNotificationsData();
  },

  clearAllNotifications() {
    this.notifications = [];
    this.saveNotificationsData();
  },

  unreadNotificationsCount() {
    return this.notifications.filter((n) => !n.read).length;
  },

  // ========== Reminder Picker ==========
  // زر الساعة في بطاقة الطرد: يفتح نافذة إنشاء مهمة كاملة مربوطة بالطرد،
  // والتذكير الناتج هو نفسه مهمة تظهر في صفحة المهام.
  openReminderPicker(parcelId) {
    this.reminderPickerParcelId = parcelId;
    if (typeof this.openParcelTask === "function") {
      this.openParcelTask(parcelId);
      return;
    }

    // بديل احتياطي في حال عدم تحميل نظام المهام
    const parcel = this.parcels.find((p) => p.id === parcelId);
    if (parcel && parcel.reminderTime) {
      const [hour, minute] = parcel.reminderTime.split(":");
      this.reminderTime = { hour, minute };
    } else {
      const now = new Date();
      this.reminderTime = {
        hour: now.getHours().toString().padStart(2, "0"),
        minute: now.getMinutes().toString().padStart(2, "0"),
      };
    }
    this.showReminderPicker = true;
  },

  removeParcelReminder(parcelId) {
    const parcel = this.parcels.find((p) => p.id === parcelId);
    if (parcel) {
      parcel.reminderTime = null;
      parcel.reminderTriggered = false;

      // حذف المهمة المرتبطة التي أُنشئت من زر التذكير
      if (typeof this.tasks !== "undefined" && Array.isArray(this.tasks)) {
        const before = this.tasks.length;
        const autoPrefix = this.t ? this.t("tasks.auto_title_prefix") : "متابعة الطرد";
        this.tasks = this.tasks.filter(
          (t) => !(
            t.parcelId === parcelId &&
            t.title &&
            (t.autoGenerated === true ||
              String(t.title).indexOf(autoPrefix) === 0 ||
              String(t.title).indexOf("متابعة الطرد") === 0)
          ),
        );
        if (this.tasks.length !== before && typeof this.persistTasks === "function") {
          this.persistTasks();
        }
      }

      this.markParcelDirty(parcel);
      this.saveData();
    }
  },


  formatNotificationTime(isoString) {
    if (!isoString) return "";
    const date = new Date(isoString);
    return date.toLocaleTimeString(this.currentLocale(), {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: this.hourCycle(),
    });
  },

  // ========== Tags (التمييز) ==========
  addTag() {
    const name = String(this.newTagForm?.name || "").trim();
    if (!name) return;

    if (this.newTagForm?.scope === "municipality" && !String(this.newTagForm?.municipality || "").trim()) {
      this.showToast(this.t('msg.municipality_required'), 'error');
      return;
    }

    let tagName = name;
    if (!tagName.startsWith("@")) {
      tagName = "@" + tagName;
    }

    if (!this.settings.tags.includes(tagName)) {
      this.settings.tags.push(tagName);
    }
    if (!Array.isArray(this.settings.tagOrder)) {
      this.settings.tagOrder = [];
    }
    if (!this.settings.tagOrder.includes(tagName)) {
      this.settings.tagOrder.push(tagName);
    }

    this.settings.tagMetadata = this.settings.tagMetadata || {};
    this.settings.tagMetadata[tagName] = {
      name: tagName,
      color: this.newTagForm?.color || "#8b5cf6",
      scope: this.newTagForm?.scope === "municipality" ? "municipality" : "global",
      municipality: this.newTagForm?.scope === "municipality" ? String(this.newTagForm?.municipality || "").trim() : "",
    };

    this.saveSettings();
    this.newTagForm = {
      name: "",
      color: "#8b5cf6",
      scope: "global",
      municipality: "",
    };
  },

  // ========== Custom Statuses ==========
  addCustomStatus() {
    const name = this.newCustomStatus.name.trim();
    if (!name) return;
    const exists = this.allStatuses.some((s) => s.name === name);
    if (exists) return;
    const colorMap = {
      "#9ca3af": { border: "border-gray-400", dot: "bg-gray-400" },
      "#f97316": { border: "border-orange-400", dot: "bg-orange-400" },
      "#eab308": { border: "border-yellow-400", dot: "bg-yellow-400" },
      "#3b82f6": { border: "border-blue-400", dot: "bg-blue-400" },
      "#10b981": { border: "border-green-500", dot: "bg-green-500" },
      "#ef4444": { border: "border-red-500", dot: "bg-red-500" },
      "#8b5cf6": { border: "border-violet-500", dot: "bg-violet-500" },
      "#ec4899": { border: "border-pink-500", dot: "bg-pink-500" },
      "#06b6d4": { border: "border-cyan-500", dot: "bg-cyan-500" },
    };
    const cm = colorMap[this.newCustomStatus.color] || colorMap["#9ca3af"];
    this.settings.customStatuses.push({
      name,
      color: cm.border,
      dot: cm.dot,
      icon: this.newCustomStatus.icon,
      hex: this.newCustomStatus.color,
    });
    if (!this.settings.statusActionEnabled) {
      this.settings.statusActionEnabled = {};
    }
    this.settings.statusActionEnabled[name] = true;
    this.newCustomStatus = { name: "", color: "#9ca3af", icon: "fa-tag" };
    this.saveSettings();
  },

  removeCustomStatus(statusName) {
    this.settings.customStatuses = this.settings.customStatuses.filter(
      (s) => s.name !== statusName,
    );
    this.parcels.forEach((p) => {
      if (p.status === statusName) {
        p.status = "دون إجراء";
        p.statusUpdatedAt = new Date().toISOString();
      }
    });
    this.saveSettings();
  },

  openStatusOrderModal() {
    this.statusOrderList = this.allStatuses.map((s) => ({
      name: s.name,
      color: s.color,
      dot: s.dot,
      icon: s.icon,
      isCustom: !!s.isCustom,
    }));
    this.showStatusOrderModal = true;
  },

  moveStatusInOrder(index, direction) {
    const newIndex = index + direction;
    if (newIndex < 0 || newIndex >= this.statusOrderList.length) return;
    const list = [...this.statusOrderList];
    const temp = list[index];
    list[index] = list[newIndex];
    list[newIndex] = temp;
    this.statusOrderList = list;
  },

  saveStatusOrder() {
    this.settings.statusOrder = this.statusOrderList.map((s) => s.name);
    this.showStatusOrderModal = false;
    this.saveSettings();
  },

  resetStatusOrder() {
    this.settings.statusOrder = [];
    this.showStatusOrderModal = false;
    this.saveSettings();
  },

  // ========== Status Groups (تجميعات الحالات) ==========
  normalizeStatusGroups() {
    if (!Array.isArray(this.settings.statusGroups)) {
      this.settings.statusGroups = [];
    }
    this.settings.statusGroups.forEach((g) => {
      if (!g.id) g.id = 'sg' + Date.now() + Math.random().toString(36).slice(2, 6);
      if (!g.statuses) g.statuses = [];
      if (!g.icon) g.icon = 'fa-layer-group';
      if (!g.color) g.color = '#6b7280';
      if (g.layout !== 'row' && g.layout !== 'column') g.layout = 'column';
    });
  },

  addStatusGroup() {
    this.normalizeStatusGroups();
    const newGroup = {
      id: 'sg' + Date.now() + Math.random().toString(36).slice(2, 6),
      name: this.t('msg.group_default_name'),
      icon: 'fa-layer-group',
      color: '#6b7280',
      layout: 'column',
      statuses: [],
    };
    this.settings.statusGroups.push(newGroup);
    this.expandedStatusGroupId = newGroup.id;
    this.saveSettings();
    this.showToast(this.t('msg.group_created'), 'success');
  },

  removeStatusGroup(id) {
    this.settings.statusGroups = (this.settings.statusGroups || []).filter((g) => g.id !== id);
    if (this.expandedStatusGroupId === id) this.expandedStatusGroupId = null;
    this.saveSettings();
    this.showToast(this.t('msg.group_deleted'), 'info');
  },

  toggleStatusGroupExpand(groupId) {
    this.expandedStatusGroupId = this.expandedStatusGroupId === groupId ? null : groupId;
  },

  availableStatusesForGroup(group) {
    const assigned = new Set();
    (this.settings.statusGroups || []).forEach((g) => (g.statuses || []).forEach((s) => assigned.add(s)));
    return this.allStatuses.filter((s) => !assigned.has(s.name));
  },

  addStatusToGroup(group, statusName) {
    if (!statusName) return;
    // إزالة الحالة من أي تجميع آخر (حالة واحدة = تجميع واحد)
    (this.settings.statusGroups || []).forEach((g) => {
      if (g.id !== group.id) {
        g.statuses = (g.statuses || []).filter((s) => s !== statusName);
      }
    });
    if (!group.statuses) group.statuses = [];
    if (!group.statuses.includes(statusName)) group.statuses.push(statusName);
    if (this.statusGroupSelection) this.statusGroupSelection[group.id] = '';
    this.saveSettings();
  },

  removeStatusFromGroup(group, statusName) {
    group.statuses = (group.statuses || []).filter((s) => s !== statusName);
    this.saveSettings();
  },

  moveStatusInGroup(group, index, direction) {
    const newIndex = index + direction;
    if (newIndex < 0 || newIndex >= group.statuses.length) return;
    const temp = group.statuses[index];
    group.statuses[index] = group.statuses[newIndex];
    group.statuses[newIndex] = temp;
    this.saveSettings();
  },

  setStatusGroupLayout(group, layout) {
    group.layout = layout;
    this.saveSettings();
  },

  removeTag(tagName) {
    this.settings.tags = this.settings.tags.filter((t) => t !== tagName);
    this.settings.tagOrder = (this.settings.tagOrder || []).filter((t) => t !== tagName);
    if (this.settings.tagMetadata) {
      delete this.settings.tagMetadata[tagName];
    }
    this.parcels.forEach((p) => {
      if (p.tag === tagName) {
        p.tag = null;
      }
    });
    this.saveSettings();
  },

  openTagPicker(parcelId) {
    this.pauseSmartTagSorting(1000);
    this.tagPickerParcelId = parcelId;
    this.quickTagInput = "";
    this.quickTagForm = {
      name: "",
      color: "#8b5cf6",
      scope: "global",
      municipality: this.parcels.find((p) => p.id === parcelId)?.municipality || "",
    };
    this.showQuickTagForm = false;
    this.showTagPicker = true;
  },

  addQuickTag() {
    const name = String(this.quickTagForm?.name || "").trim();
    if (!name) return;

    const parcel = this.parcels.find((p) => p.id === this.tagPickerParcelId);
    const scope = this.quickTagForm?.scope === "municipality" ? "municipality" : "global";
    const municipality = scope === "municipality" ? (parcel?.municipality || this.quickTagForm?.municipality || "") : "";

    if (scope === "municipality" && !municipality.trim()) {
      this.showToast(this.t('msg.municipality_required'), 'error');
      return;
    }

    let tagName = name;
    if (!tagName.startsWith("@")) {
      tagName = "@" + tagName;
    }

    if (!this.settings.tags.includes(tagName)) {
      this.settings.tags.push(tagName);
    }
    if (!Array.isArray(this.settings.tagOrder)) {
      this.settings.tagOrder = [];
    }
    if (!this.settings.tagOrder.includes(tagName)) {
      this.settings.tagOrder.push(tagName);
    }

    this.settings.tagMetadata = this.settings.tagMetadata || {};
    this.settings.tagMetadata[tagName] = {
      name: tagName,
      color: this.quickTagForm?.color || "#8b5cf6",
      scope,
      municipality,
    };

    this.saveSettings();
    this.selectTagForParcel(tagName);
    this.showQuickTagForm = false;
    this.quickTagForm = {
      name: "",
      color: "#8b5cf6",
      scope: "global",
      municipality: parcel?.municipality || "",
    };
  },

  selectTagForParcel(tagName) {
    const parcel = this.parcels.find((p) => p.id === this.tagPickerParcelId);
    if (parcel) {
      this.pauseSmartTagSorting(500);
      parcel.tag = tagName;
      this.markParcelDirty(parcel);
      this.saveData();
      this.resumeSmartTagSorting();
      this.closeTagPicker();
      this.scrollParcelIntoViewAfterUpdate(parcel.id);
      return;
    }

    this.closeTagPicker();
  },

  closeTagPicker() {
    this.showTagPicker = false;
    this.showQuickTagForm = false;
    this.tagPickerParcelId = null;
    this.resumeSmartTagSorting();
  },

  removeParcelTag(parcelId) {
    const parcel = this.parcels.find((p) => p.id === parcelId);
    if (parcel) {
      this.pauseSmartTagSorting(500);
      parcel.tag = null;
      this.markParcelDirty(parcel);
      this.saveData();
      this.resumeSmartTagSorting();
      this.scrollParcelIntoViewAfterUpdate(parcel.id);
    }
  },

  getUsedTags() {
    const tags = new Set();
    if (this.filters.tag) {
      tags.add(this.filters.tag);
    }

    const municipality = this.filters.municipality || "";
    (this.parcels || []).forEach((parcel) => {
      const tagName = String(parcel?.tag || "").trim();
      if (!tagName) return;

      const tagDefinition = this.getTagDefinition(tagName);
      if (!tagDefinition) return;

      if (tagDefinition.scope === "municipality") {
        if (!municipality || tagDefinition.municipality === municipality) {
          tags.add(tagName);
        }
        return;
      }

      tags.add(tagName);
    });

    const orderedTags = Array.from(tags);
    const order = this.settings.tagOrder || [];
    return orderedTags.sort((a, b) => {
      const indexA = order.indexOf(a);
      const indexB = order.indexOf(b);
      if (indexA === -1 && indexB === -1) return a.localeCompare(b);
      if (indexA === -1) return 1;
      if (indexB === -1) return -1;
      return indexA - indexB;
    });
  },

  initTagSortable() {
    if (!this.settings.smartTagSortingEnabled) return;
    const el = document.getElementById("tag-order-list");
    if (!el) return;
    // لا تُعاد التهيئة أثناء سحب ترتيب التمييزات
    if (this._tagSortDragging) return;
    // نفس العنصر: المثيل ما زال صالحاً — لا داعي للدمار وإعادة الإنشاء
    if (this.tagSortInstance && this.tagSortInstance.el === el) return;
    if (this.tagSortInstance) {
      this.tagSortInstance.destroy();
      this.tagSortInstance = null;
    }
    this.tagSortInstance = Sortable.create(el, {
      animation: 120,
      handle: '.tag-drag-handle',
      ghostClass: 'opacity-50',
      scroll: true,
      scrollSensitivity: 80,
      scrollSpeed: 14,
      onStart: () => {
        this._tagSortDragging = true;
      },
      onEnd: () => {
        this._tagSortDragging = false;
        this.updateTagOrder();
      },
    });
  },

  updateTagOrder() {
    const el = document.getElementById("tag-order-list");
    if (!el) return;
    const orderedTags = Array.from(el.querySelectorAll('[data-tag]'))
      .map((item) => item.getAttribute('data-tag'))
      .filter(Boolean);
    if (orderedTags.length > 0) {
      const existing = Array.isArray(this.settings.tagOrder) ? this.settings.tagOrder : [];
      const remaining = existing.filter((tag) => !orderedTags.includes(tag));
      this.settings.tagOrder = [...orderedTags, ...remaining];
      // حفظ مؤجّل: ترتيب التمييزات بالسحب لا يحتاج كتابة فورية ثقيلة
      this.saveSettingsDeferred();
    }
  },

  pauseSmartTagSorting(duration = 400) {
    if (!this.settings.smartTagSortingEnabled) return;
    this.smartTagSortingPaused = true;
    if (this._smartTagSortingTimer) {
      clearTimeout(this._smartTagSortingTimer);
    }
    this._smartTagSortingTimer = setTimeout(() => {
      this.smartTagSortingPaused = false;
      this._smartTagSortingTimer = null;
    }, duration);
  },

  resumeSmartTagSorting() {
    if (this._smartTagSortingTimer) {
      clearTimeout(this._smartTagSortingTimer);
      this._smartTagSortingTimer = null;
    }
    this.smartTagSortingPaused = false;
  },

  scrollParcelIntoView(parcelId) {
    this.$nextTick(() => {
      const el = document.getElementById('parcel-card-' + parcelId);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
  },

  scrollParcelIntoViewAfterUpdate(parcelId) {
    // ميزة تتبع البطاقة: تمرير تلقائي للحفاظ على رؤية البطاقة بعد إعادة الترتيب
    if (this.settings && this.settings.cardTrackingEnabled === false) return;
    this.$nextTick(() => {
      requestAnimationFrame(() => {
        const el = document.getElementById('parcel-card-' + parcelId);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      });
    });
  },

  filterByTag(tagName) {
    this.filters.tag = tagName;
    this.showTagsDropdown = false;
  },

  // ========== Authentication Methods ==========
  loadCurrentUser() {
    this.initDeviceId();
    const userData = localStorage.getItem("swipex_user");
    if (userData) {
      const parsed = JSON.parse(userData);
      if (parsed && parsed.email) {
        this.currentUser = parsed;
        this.settingsPasswordForm = {
          ...this.settingsPasswordForm,
          email: parsed.email
        };
      }
    }

    if (typeof firebase !== "undefined" && firebase.auth) {
      firebase.auth().onAuthStateChanged((user) => {
        if (user && user.email) {
          const savedToken = this.currentUser?.accessToken || null;
          this.currentUser = {
            uid: user.uid,
            email: user.email,
            displayName: user.displayName,
            photoURL: user.photoURL,
            accessToken: savedToken,
          };
          this.settingsPasswordForm = {
            ...this.settingsPasswordForm,
            email: user.email
          };
          localStorage.setItem("swipex_user", JSON.stringify(this.currentUser));
          console.log("✓ تم تسجيل الدخول:", user.email);

          // تفعيل المستمع الفوري (loadData سيتكفل بتحميل البيانات)
          if (!this._firestoreLoaded) {
            console.log("🔄 تفعيل المستمع الفوري...");
            this.initFirestoreListener();
            this._firestoreLoaded = true;

            // تفعيل مستمعات V2 الفردية مبكراً (في الخلفية) بدل انتظار انتهاء الهجرة
            this.initV2Listeners();

            // هجرة البيانات إلى البنية V2 + المستمع الفردي (الاحتياطي لو لم يُفعّل أعلاه)
            this.migrateToV2Structure().then(() => {
              if (this._v2ParcelsUnsub) return;
              this._v2ParcelsUnsub = firestoreSync.listenToParcelsV2((id, data, type) => {
                this.applyIncomingParcelChange(id, data, type);
              });
              console.log("✓ تم تفعيل مستمع V2 للطرود الفردية");

            });
          }
        } else {
          this.currentUser = null;
          localStorage.removeItem("swipex_user");
          console.log("⚠ لم يتم تسجيل الدخول - إعادة التوجيه لصفحة الدخول");
          window.location.href = "login.html";
        }
      });
    }
  },

  async saveAccountPassword() {
    if (typeof firebase === "undefined" || !firebase.auth || !firebase.auth().currentUser) {
      this.showToast(this.t('msg.login_required'), 'error');
      return;
    }

    const user = firebase.auth().currentUser;
    const email = (this.currentUser?.email || user.email || '').trim();
    const password = (this.settingsPasswordForm.password || '').trim();
    const confirmPassword = (this.settingsPasswordForm.confirmPassword || '').trim();

    if (!email || !password || !confirmPassword) {
      this.showToast(this.t('msg.credentials_required'), 'error');
      return;
    }

    if (password.length < 6) {
      this.showToast(this.t('msg.password_too_short'), 'error');
      return;
    }

    if (password !== confirmPassword) {
      this.showToast(this.t('settings.password_mismatch'), 'error');
      return;
    }

    try {
      const hasPasswordProvider = user.providerData.some(provider => provider.providerId === 'password');

      if (hasPasswordProvider) {
        await user.updatePassword(password);
        this.showToast(this.t('msg.password_updated'), 'success');
      } else {
        const credential = firebase.auth.EmailAuthProvider.credential(email, password);
        await user.linkWithCredential(credential);
        this.showToast(this.t('msg.password_created'), 'success');
      }

      this.settingsPasswordForm.password = '';
      this.settingsPasswordForm.confirmPassword = '';
    } catch (error) {
      console.error('Password update error:', error);

      switch (error.code) {
        case 'auth/requires-recent-login':
          this.showToast(this.t('msg.reauth_required'), 'error');
          break;
        case 'auth/email-already-in-use':
          this.showToast(this.t('msg.email_already_used'), 'error');
          break;
        case 'auth/weak-password':
          this.showToast(this.t('msg.password_weak'), 'error');
          break;
        case 'auth/provider-already-linked':
          this.showToast(this.t('msg.password_already_set'), 'info');
          break;
        default:
          this.showToast(error.message || this.t('msg.password_update_failed'), 'error');
      }
    }
  },

  async refreshAccessToken() {
    if (typeof firebase === "undefined" || !firebase.auth) return;
    const user = firebase.auth().currentUser;
    if (!user) return;

    try {
      const provider = new firebase.auth.GoogleAuthProvider();
      provider.addScope("https://www.googleapis.com/auth/spreadsheets");
      provider.addScope("https://www.googleapis.com/auth/drive.file");
      const result = await user.reauthenticateWithPopup(provider);
      if (result.credential) {
        this.currentUser.accessToken = result.credential.accessToken;
        localStorage.setItem("swipex_user", JSON.stringify(this.currentUser));
        console.log("تم تجديد Access Token");
      }
    } catch (error) {
      console.error("فشل تجديد Token:", error);
    }
  },

  async syncNow() {
    if (this._syncNowInProgress) return;
    this._syncNowInProgress = true;
    this.syncStatus = "syncing";
    console.log("🔄 بدء المزامنة الفورية...");

    try {
      if (firestoreSync.isAvailable()) {
        // سحب الفروقات أولاً من البنية V2 (منذ آخر مزامنة لهذا الجهاز)
        console.log("📥 سحب الفروقات من Firestore...");

        const syncMeta = await firestoreSync.getSyncMeta();
        const sinceMillis = syncMeta && syncMeta.lastSyncedAt
          ? (typeof syncMeta.lastSyncedAt.toMillis === 'function'
              ? syncMeta.lastSyncedAt.toMillis()
              : new Date(syncMeta.lastSyncedAt).getTime())
          : 0;

        const changedParcels = await Promise.race([
          firestoreSync.pullChangedParcels(sinceMillis),
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error("SYNC_LOAD_TIMEOUT")), 8000)
          )
        ]).catch(e => {
          if (e.message === "SYNC_LOAD_TIMEOUT") {
            console.log("⏳ تجاوزت مهلة السحب - متابعة بالبيانات المحلية");
            return [];
          }
          throw e;
        });

        changedParcels.forEach((item) => this.applyIncomingParcelChange(item.tracking, item, 'modified'));

        // دفع التعديلات المحلية تزايديًا (سجل منفصل لكل طرد/عنصر)
        if (this._dirtyParcels && this._dirtyParcels.size) {
          firestoreSync.pushDirtyParcels(this._dirtyParcels, t => this.parcels.find(p => (p.tracking || '').trim() === t) || null);
        }

        // حفظ الإعدادات والمهام فقط (كتلة واحدة صغيرة لكل منهما - لا كتلة طرود/أرشيف)
        console.log("💾 حفظ البيانات المدمجة...");

        const syncPayload = { tasks: this.tasks };
        if (this._settingsDirty) {
          syncPayload.settings = { ...this.settings, _sessionDate: this.sessionDate };
          syncPayload.settingsKeys = [...new Set([...this.collectChangedSettingsKeys(), "_sessionDate"])];
        }
        const saved = await Promise.race([
          firestoreSync.saveAll(syncPayload),
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error("SYNC_SAVE_TIMEOUT")), 8000)
          )
        ]).catch(e => {
          if (e.message === "SYNC_SAVE_TIMEOUT") {
            console.log("⏳ تجاوزت مهلة الحفظ");
            return false;
          }
          throw e;
        });

        if (saved) {
          let syncMetaTimer;
          const metaUpdated = await Promise.race([
            firestoreSync.updateSyncMeta(),
            new Promise((resolve) => {
              syncMetaTimer = setTimeout(() => resolve(false), 8000);
            }),
          ]).finally(() => clearTimeout(syncMetaTimer));
          if (!metaUpdated) {
            console.warn("تعذر تحديث مؤشر المزامنة؛ ستُسحب التغييرات مجدداً في المزامنة القادمة.");
          }
        }

        if (this.settings.archiveSyncEnabled) {
          await this.migrateLegacyLocalArchiveToCloud();
        }
        this.syncStatus = saved ? "synced" : "error";
        this.syncLocalStorage();
      } else {
        console.log("⚠ Firestore غير متاح");
        this.syncStatus = "idle";
      }
    } catch (e) {
      console.error("❌ خطأ في المزامنة:", e);
      this.syncStatus = "error";
    } finally {
      this._syncNowInProgress = false;
    }
  },

  openSmsEditor(key) {
    this.smsEditorKey = key;
    this.smsEditorText = this.settings[key] || "";
    this.showSmsEditor = true;
    this.$nextTick(() => {
      if (this.$refs.smsEditorTextarea) {
        this.$refs.smsEditorTextarea.focus();
      }
    });
  },

  insertSmsTag(tag) {
    const textarea = this.$refs.smsEditorTextarea;
    if (!textarea) {
      this.smsEditorText += tag;
      return;
    }
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const text = this.smsEditorText;
    this.smsEditorText = text.substring(0, start) + tag + text.substring(end);
    this.$nextTick(() => {
      const pos = start + tag.length;
      textarea.setSelectionRange(pos, pos);
      textarea.focus();
    });
  },

  saveSmsEditor() {
    this.settings[this.smsEditorKey] = this.smsEditorText;
    this.saveSettings();
    this.showSmsEditor = false;
  },

  closeSmsEditor() {
    this.showSmsEditor = false;
  },

  async logout() {
    try {
      // إلغاء مستمع Firestore
      if (this.firestoreUnsub) {
        this.firestoreUnsub();
        this.firestoreUnsub = null;
      }
      // إلغاء مستمع V2
      if (this._v2ParcelsUnsub) {
        this._v2ParcelsUnsub();
        this._v2ParcelsUnsub = null;
      }
      if (this._v2ArchiveUnsub) {
        this._v2ArchiveUnsub();
        this._v2ArchiveUnsub = null;
      }

      // إلغاء المؤقتات المعلقة
      if (firestoreSync._saveTimeout) {
        clearTimeout(firestoreSync._saveTimeout);
        firestoreSync._saveTimeout = null;
      }

      // تسجيل الخروج من Firebase أولاً (قبل مسح IndexedDB)
      if (typeof firebase !== "undefined" && firebase.auth) {
        try {
          await firebase.auth().signOut();
        } catch (e) {
          console.warn("فشل تسجيل الخروج من Firebase:", e);
        }
      }

      // مسح localStorage و sessionStorage بالكامل
      localStorage.clear();
      sessionStorage.clear();

      // مسح IndexedDB (كاش Firestore)
      if (window.indexedDB) {
        try {
          const dbs = await window.indexedDB.databases();
          for (const db of dbs) {
            window.indexedDB.deleteDatabase(db.name);
          }
        } catch (e) {
          const knownDBs = [
            "firebaseLocalStorageDb",
            "firebase-heartbeat-database",
            "firestore/[DEFAULT]/swipex-pro/main",
            "firebase-installations-database",
          ];
          knownDBs.forEach((name) => {
            try {
              window.indexedDB.deleteDatabase(name);
            } catch (e2) {}
          });
        }
      }

      // إعادة التوجيه لصفحة تسجيل الدخول
      this.currentUser = null;
      this._firestoreLoaded = false;
      this.showUserMenu = false;
      window.location.href = "login.html?switch=1";
    } catch (error) {
      console.error("Logout error:", error);
      window.location.href = "login.html?switch=1";
    }
  },

  // ========== Celebration (مُتدرّج الشدّة عند التسليم) ==========
  // المحطات: احتفال متوسط عند 10/25/50/100 طرد مُسلَّم في اليوم

  _celebrationReducedMotion() {
    try {
      return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    } catch (e) {
      return false;
    }
  },

  // مركز البطاقة في الشاشة (نسبةً إلى الإحداثيات النسبية) لتمرير نثار الاحتفال عليها
  _celebrationOrigin(parcel) {
    const fallback = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    if (!parcel || parcel.id == null) return fallback;
    let el = null;
    try {
      el = document.getElementById("parcel-card-" + parcel.id);
    } catch (e) {
      el = null;
    }
    if (!el) return fallback;
    const r = el.getBoundingClientRect();
    if (!r || !r.width) return fallback;
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  },

  // نغمة قصيرة جداً (Web Audio، بلا ملف صوتي) + اهتزاز على المحطات
  _playDeliveryCue(big) {
    if (!this.settings.deliveryCueEnabled) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) {
        if (!this._cueCtx) this._cueCtx = new Ctx();
        const ctx = this._cueCtx;
        if (ctx.state === "suspended") ctx.resume();
        const now = ctx.currentTime;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(big ? 880 : 660, now);
        osc.frequency.exponentialRampToValueAtTime(big ? 1320 : 880, now + 0.07);
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(big ? 0.09 : 0.045, now + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
        osc.connect(gain).connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.18);
      }
    } catch (e) {
      /* الصوت غير متاح */
    }
    if (big && navigator.vibrate) {
      try {
        navigator.vibrate(20);
      } catch (e) {
        /* الاهتزاز غير مدعوم */
      }
    }
  },

  // 1) كل عملية تسليم: حلقة تأكيد محلية على البطاقة (لا تحجب الشاشة)
  _celebrateLocal(parcel) {
    if (this._celebrationReducedMotion()) return;
    const o = this._celebrationOrigin(parcel);
    this.celebrationPulse = { x: o.x, y: o.y, token: ++this._celebrationToken };
    clearTimeout(this._pulseTimer);
    this._pulseTimer = setTimeout(() => {
      this.celebrationPulse = null;
    }, 700);
  },

  // 2) المحطات + 3) بلوغ هدف اليوم: لحظة واحدة كبيرة، مرة واحدة يومياً لكل محطة
  //    يُرجع true إذا أُطلقت نغمة كبيرة، حتى لا تُضاف إليها نغمة التسليم العادية
  _celebrateMilestone(count, parcel, activeCount) {
    const list = this.deliveryMilestones || [10, 25, 50, 100];
    const hit = list.find((m) => count === m);

    // هدف اليوم = لم يبقَ أي طرد نشط (نفس تعريف remainingCount في التطبيق)
    const active = Number.isFinite(activeCount)
      ? activeCount
      : typeof this.remainingCount === "function"
        ? this.remainingCount()
      : (this.parcels || []).filter(
          (p) => ["تم التسليم", "إلغاء الطلبية", "استرجاع"].indexOf(p.status) === -1
        ).length;
    const goalHit = active === 0 && count > 0 && !this._celebrationSeen.g;

    // عند 100 مع اكتمال الهدف: بطاقة الهدف وحدها (أقوى لحظة، لا تكرار)
    if (hit && !this._celebrationSeen["m" + hit] && !goalHit) {
      this._celebrationSeen["m" + hit] = true;
      this.celebrationMilestone = { count };
      this._celebrateBurst(parcel);
      this._playDeliveryCue(true);
      clearTimeout(this._milestoneTimer);
      this._milestoneTimer = setTimeout(() => {
        this.celebrationMilestone = null;
      }, 2800);
      this._persistCelebrationSeen();
      return true;
    }

    if (goalHit) {
      this._celebrationSeen.g = true;
      this.celebrationGoal = { count };
      this._celebrateBurst(parcel);
      this._playDeliveryCue(true);
      clearTimeout(this._goalTimer);
      this._goalTimer = setTimeout(() => {
        this.celebrationGoal = null;
      }, 4200);
      this._persistCelebrationSeen();
      return true;
    }

    return false;
  },

  // دفعة قصاصات صغيرة محصورة حول البطاقة (12 قطعة بدل 50 على الشاشة كلها)
  _celebrateBurst(parcel) {
    if (this._celebrationReducedMotion()) return;
    const o = this._celebrationOrigin(parcel);
    this.celebrationBurst = { x: o.x, y: o.y, token: ++this._celebrationToken };
    clearTimeout(this._burstTimer);
    this._burstTimer = setTimeout(() => {
      this.celebrationBurst = null;
    }, 1100);
  },

  // المحطات تُطلق مرة واحدة في اليوم فقط
  _persistCelebrationSeen() {
    try {
      const today = String(this.sessionDate || "").slice(0, 10);
      const seen = { __day: today, m: [], g: false };
      Object.keys(this._celebrationSeen || {}).forEach((k) => {
        if (k === "g") seen.g = true;
        else if (k.charAt(0) === "m") seen.m.push(Number(k.slice(1)));
      });
      window.localStorage.setItem("swipex_celebration_seen", JSON.stringify(seen));
    } catch (e) {
      /* التخزين غير متاح */
    }
  },

  _loadCelebrationSeen() {
    this._celebrationSeen = {};
    try {
      const raw = JSON.parse(window.localStorage.getItem("swipex_celebration_seen") || "{}");
      if (raw.__day !== String(this.sessionDate || "").slice(0, 10)) return;
      (raw.m || []).forEach((n) => {
        this._celebrationSeen["m" + n] = true;
      });
      if (raw.g) this._celebrationSeen.g = true;
    } catch (e) {
      this._celebrationSeen = {};
    }
  },

  // يبدأ الاحتفال قبل حفظ حالة التسليم، ثم يكمل الحفظ بعد اختفاء عناصره المرئية.
  celebrateDelivered(parcel, onComplete) {
    let duration = 0;
    try {
      const wasDelivered = parcel.status === "تم التسليم";
      const count = (this.parcels || []).filter((p) => p.status === "تم التسليم").length +
        (wasDelivered ? 0 : 1);
      const activeCount = Math.max(
        0,
        (typeof this.remainingCount === "function" ? this.remainingCount() : 0) -
          (wasDelivered ? 0 : 1)
      );
      this._celebrateLocal(parcel);
      // نغمة واحدة فقط: إن أطلقت المحطة/الهدف نغمة كبيرة فلا نضيف العادية فوقها
      const milestone = this._celebrateMilestone(count, parcel, activeCount);
      if (milestone) duration = this.celebrationGoal ? 4500 : 3100;
      else {
        this._playDeliveryCue(false);
        duration = this._celebrationReducedMotion() ? 0 : 700;
      }
    } catch (e) {
      console.warn("تعذّر تشغيل احتفال التسليم:", e);
    }
    if (onComplete) setTimeout(onComplete, duration);
  },

  // ========== Dashboard Stats ==========
  openDashboard() {
    this.showDashboard = true;
    this.drawerOpen = false;
  },

  openGuide() {
    this.showGuide = true;
  },

  openArchive() {
    // الأرشيف صفحة مستقلة الآن
    this.showTopMenu = false;
    this.showDashboard = false;
    window.location.href = 'archive.html';
  },

  getDashboardStats() {
    const stats = {};
    this.allStatuses.forEach((s) => {
      stats[s.name] = this.parcels.filter((p) => p.status === s.name).length;
    });
    return stats;
  },

  getTopMunicipalities() {
    const counts = {};
    this.parcels.forEach((p) => {
      if (p.municipality) {
        counts[p.municipality] = (counts[p.municipality] || 0) + 1;
      }
    });
    return Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6);
  },

  getDeliveryRate() {
    if (this.parcels.length === 0) return 0;
    const delivered = this.parcels.filter(
      (p) => p.status === "تم التسليم",
    ).length;
    return Math.round((delivered / this.parcels.length) * 100);
  },

  getMaxMunicipalityCount() {
    const top = this.getTopMunicipalities();
    return top.length > 0 ? top[0][1] : 1;
  },

  // ========== Daily Summary ==========
  getDailySummary() {
    // تمرير واحد لعدّ كل الحالات: كانت عدة filter فوق الطرود لكل حالة
    // (الدالة تُستدعى أكثر من مرة في القالب عند كل إعادة رسم).
    const parcels = this.parcels || [];
    const total = parcels.length;
    const counts = Object.create(null);
    for (let i = 0; i < total; i++) {
      const status = parcels[i].status;
      if (status) counts[status] = (counts[status] || 0) + 1;
    }

    const delivered = counts["تم التسليم"] || 0;
    const remaining = total - delivered;
    const cancelled = counts["إلغاء الطلبية"] || 0;
    const percentage = total > 0 ? Math.round((delivered / total) * 100) : 0;

    const coreColors = {
      "تم التسليم": "#10b981",
      "في الإنتظار": "#f97316",
      مغلق: "#eab308",
      "لا يرد": "#eab308",
      "رقم خاطئ": "#eab308",
      "مؤجل للغد": "#3b82f6",
      "إلغاء الطلبية": "#ef4444",
      "دون إجراء": "#9ca3af",
    };
    const segments = [];
    if (total > 0) {
      // ترتيب المقاطع حسب ترتيب الحالات المعرف في الإعدادات (allStatuses)
      const orderedStatuses = Array.isArray(this.allStatuses) ? this.allStatuses : [];
      const seen = new Set();
      orderedStatuses.forEach((s) => {
        if (!s || !s.name || seen.has(s.name)) return;
        seen.add(s.name);
        const count = counts[s.name] || 0;
        if (count > 0) {
          let color = coreColors[s.name];
          if (!color) {
            const cs = (this.settings.customStatuses || []).find((c) => c.name === s.name);
            color = (cs && (cs.hex || cs.color)) || "#9ca3af";
          }
          segments.push({ status: s.name, color, count, pct: (count / total) * 100 });
        }
      });
      // حالات موجودة في البيانات لكنها غير معرفة (احتياط): تُلحق في النهاية
      Object.keys(counts).forEach((status) => {
        if (seen.has(status)) return;
        segments.push({
          status,
          color: coreColors[status] || "#9ca3af",
          count: counts[status],
          pct: (counts[status] / total) * 100,
        });
      });
    }
    return { total, delivered, remaining, cancelled, percentage, segments };
  },

  getFilteredParcelsSummary() {
    const list = this.filteredParcels || [];
    const count = list.length;
    const amount = list.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
    return { count, amount };
  },

  // ========== Focus Mode ==========
  enterFocusMode() {
    if (this.filteredParcels.length === 0) return;
    this.focusModeIndex = 0;
    this.focusModeActive = true;
    this.focusEditingNotes = false;
    this.focusTouchStartX = 0;
    this.focusTouchDeltaX = 0;
    this.focusSwiping = false;
  },

  exitFocusMode() {
    this.focusModeActive = false;
    this.focusEditingNotes = false;
  },

  focusGoToParcel(parcel) {
    this.focusModeActive = false;
    this.filters.search = parcel.tracking;
    this.$nextTick(() => {
      this.toggleExpand(parcel.id);
    });
  },

  getFocusParcel() {
    const list = this.filteredParcels;
    if (list.length === 0) return null;
    if (this.focusModeIndex >= list.length) this.focusModeIndex = 0;
    return list[this.focusModeIndex];
  },

  getFocusTotal() {
    return this.filteredParcels.length;
  },

  focusNext() {
    const total = this.getFocusTotal();
    if (total === 0) {
      this.exitFocusMode();
      return;
    }
    this.focusModeIndex = (this.focusModeIndex + 1) % total;
    this.focusEditingNotes = false;
  },

  focusPrev() {
    const total = this.getFocusTotal();
    if (total === 0) {
      this.exitFocusMode();
      return;
    }
    this.focusModeIndex = (this.focusModeIndex - 1 + total) % total;
    this.focusEditingNotes = false;
  },

  focusChangeStatus(parcel, newStatus) {
    this.setParcelStatus(parcel, newStatus);
  },

  focusCall(parcel) {
    if (parcel.phone2) {
      this.phonePickerParcel = parcel;
      this.showPhonePickerModal = true;
    } else {
      this.callPhone(parcel.phone);
    }
  },

  focusSms(parcel) {
    parcel.smsSent = true;
    this.markParcelDirty(parcel);
    this.saveData();
    window.location.href = this.getSmsLink(parcel);
  },

  focusToggleNoteEdit() {
    this.focusEditingNotes = !this.focusEditingNotes;
    if (this.focusEditingNotes) {
      this.$nextTick(() => {
        if (this.$refs.focusNoteInput) {
          this.$refs.focusNoteInput.focus();
        }
      });
    }
  },

  focusSaveNote(parcel) {
    this.focusEditingNotes = false;
    if (parcel) {
      this.markParcelDirty(parcel);
    }
    this.saveData();
  },

  focusSpeech(parcel) {
    this.toggleSpeech(parcel);
  },

  // ========== Carousel ==========
  getFocusCarouselItems() {
    const list = this.filteredParcels;
    const total = list.length;
    if (total === 0) return [];
    const idx = this.focusModeIndex >= total ? 0 : this.focusModeIndex;
    if (total === 1) return [{ parcel: list[idx], offset: 0 }];
    const prevIdx = (idx - 1 + total) % total;
    const nextIdx = (idx + 1) % total;
    return [
      { parcel: list[prevIdx], offset: -100 },
      { parcel: list[idx], offset: 0 },
      { parcel: list[nextIdx], offset: 100 },
    ];
  },

  getCarouselCardStyle(item) {
    return {
      transform:
        "translateX(" +
        item.offset +
        "%) translateX(" +
        this.focusTouchDeltaX +
        "px)",
      transition: this.focusSwiping ? "none" : "transform 0.3s ease-out",
      pointerEvents: item.offset === 0 ? "auto" : "none",
    };
  },

  focusTouchStart(e) {
    if (this.focusAnimating) return;
    this.focusTouchStartX = e.touches[0].clientX;
    this.focusTouchDeltaX = 0;
    this.focusSwiping = true;
  },

  focusTouchMove(e) {
    if (!this.focusSwiping) return;
    this.focusTouchDeltaX = e.touches[0].clientX - this.focusTouchStartX;
  },

  focusTouchEnd() {
    if (!this.focusSwiping) return;
    this.focusSwiping = false;

    const el = this.$refs.focusCarousel;
    const cardWidth = el ? el.offsetWidth : window.innerWidth;

    if (this.focusTouchDeltaX > 80) {
      this.focusAnimating = true;
      this.focusTouchDeltaX = cardWidth;
      setTimeout(() => {
        this.focusSwiping = true;
        this.focusTouchDeltaX = 0;
        this.focusPrev();
        this.$nextTick(() => {
          this.focusSwiping = false;
          this.focusAnimating = false;
        });
      }, 300);
    } else if (this.focusTouchDeltaX < -80) {
      this.focusAnimating = true;
      this.focusTouchDeltaX = -cardWidth;
      setTimeout(() => {
        this.focusSwiping = true;
        this.focusTouchDeltaX = 0;
        this.focusNext();
        this.$nextTick(() => {
          this.focusSwiping = false;
          this.focusAnimating = false;
        });
      }, 300);
    } else {
      this.focusTouchDeltaX = 0;
    }
  },

  /**
   * فتح عرض الجلسات
   */
  openSessionsView() {
    this.showSessionsView = true;
    this.loadUserSessions();
  },

  /**
   * إغلاق عرض الجلسات
   */
  closeSessionsView() {
    this.showSessionsView = false;
    if (this.currentSession) {
      this.leaveSession();
    }
  },

  /**
   * تحميل جلسات المستخدم
   */
  async loadUserSessions() {
    try {
      if (typeof sessionsManager === 'undefined') {
        console.error('❌ مدير الجلسات غير متوفر');
        return;
      }

      this.sessions = await sessionsManager.getUserSessions();
      this.pendingInvites = await sessionsManager.getPendingInvites();
      console.log(`✅ تم تحميل ${this.sessions.length} جلسة و ${this.pendingInvites.length} دعوة`);
    } catch (error) {
      console.error('❌ خطأ في تحميل الجلسات:', error);
      this.showToast(this.t('msg.sessions_load_failed') + ' ' + (error.message || ''), 'error');
    }
  },

  /**
   * قبول دعوة
   */
  async acceptSessionInvite(invite) {
    try {
      if (typeof sessionsManager === 'undefined') return;

      const sessionId = await sessionsManager.acceptInvite(invite.id);
      this.showToast(this.t('msg.invite_accepted', { name: invite.sessionName }), 'success');
      
      // السماح بالحفظ في السحابة فوراً (تخطي التحميل الأولي)
      if (typeof firestoreSync !== 'undefined') {
        firestoreSync.skipInitialLoadCheck();
      }

      // تحديث البيانات
      await this.loadUserSessions();
      
      // الانضمام للجلسة
      await this.joinSession(sessionId);
    } catch (error) {
      console.error('❌ خطأ في قبول الدعوة:', error);
      this.showToast(this.t('msg.invite_accept_failed'), 'error');
    }
  },

  /**
   * رفض دعوة
   */
  async rejectSessionInvite(inviteId) {
    try {
      if (typeof sessionsManager === 'undefined') return;
      if (!confirm(this.t('msg.confirm_reject_invite'))) return;

      await sessionsManager.rejectInvite(inviteId);
      this.showToast(this.t('msg.invite_rejected'), 'info');
      await this.loadUserSessions();
    } catch (error) {
      console.error('❌ خطأ في رفض الدعوة:', error);
      this.showToast(this.t('msg.invite_reject_failed'), 'error');
    }
  },

  /**
   * فتح نافذة إنشاء جلسة جديدة
   */
  openCreateSessionModal() {
    this.newSession = {
      name: '',
      description: '',
      useCurrentFilter: true,
      selectedParcels: [],
      invites: []
    };
    this.showCreateSessionModal = true;
  },

  /**
   * إغلاق نافذة إنشاء الجلسة
   */
  closeCreateSessionModal() {
    this.showCreateSessionModal = false;
  },

  /**
   * إنشاء جلسة جديدة
   */
  async createSession() {
    try {
      if (!this.newSession.name.trim()) {
        this.showToast(this.t('msg.session_name_required'), 'error');
        return;
      }

      if (typeof sessionsManager === 'undefined') {
        console.error('❌ مدير الجلسات غير متوفر');
        return;
      }

      // تحديد الطرود المراد مشاركتها
      let parcelsToShare = [];
      if (this.newSession.useCurrentFilter) {
        // استخدام الفلتر الحالي
        parcelsToShare = this.filteredParcels;
      } else {
        // استخدام الطرود المحددة يدوياً
        parcelsToShare = this.newSession.selectedParcels;
      }

      if (parcelsToShare.length === 0) {
        this.showToast(this.t('msg.no_parcels_to_share'), 'error');
        return;
      }

      // إنشاء الجلسة
      const sessionData = {
        name: this.newSession.name,
        description: this.newSession.description,
        filters: this.filters,
        parcels: parcelsToShare,
        allowInvite: true,
        autoSync: true,
        notifyOnChanges: true
      };

      const sessionId = await sessionsManager.createSession(sessionData);

      // دعوة المستخدمين
      for (const invite of this.newSession.invites) {
        await sessionsManager.inviteUser(sessionId, invite.email, invite.role);
      }

      this.showToast(this.t('msg.session_created', { count: parcelsToShare.length }), 'success');
      this.closeCreateSessionModal();
      await this.loadUserSessions();
      
      // فتح الجلسة مباشرة
      await this.joinSession(sessionId);

    } catch (error) {
      console.error('❌ خطأ في إنشاء الجلسة:', error);
      this.showToast(this.t('msg.session_create_failed'), 'error');
    }
  },

  /**
   * إضافة دعوة لمستخدم
   */
  addInviteToSession() {
    if (!this.newInvite.email.trim()) {
      this.showToast(this.t('msg.email_required'), 'error');
      return;
    }

    // التحقق من صحة البريد الإلكتروني
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(this.newInvite.email)) {
      this.showToast(this.t('msg.email_invalid'), 'error');
      return;
    }

    // التحقق من عدم تكرار البريد
    if (this.newSession.invites.some(inv => inv.email === this.newInvite.email)) {
      this.showToast(this.t('msg.already_invited'), 'error');
      return;
    }

    this.newSession.invites.push({
      email: this.newInvite.email,
      role: this.newInvite.role
    });

    this.newInvite = { email: '', role: 'editor' };
    this.showToast(this.t('msg.invite_added'), 'success');
  },

  /**
   * إزالة دعوة
   */
  removeInvite(index) {
    this.newSession.invites.splice(index, 1);
  },

  /**
   * الانضمام لجلسة
   */
  async joinSession(sessionId) {
    try {
      if (typeof sessionsManager === 'undefined') {
        console.error('❌ مدير الجلسات غير متوفر');
        return;
      }

      // السماح بالحفظ في السحابة فوراً (تخطي التحميل الأولي)
      if (typeof firestoreSync !== 'undefined') {
        firestoreSync.skipInitialLoadCheck();
      }

      // تحميل بيانات الجلسة
      this.currentSession = await sessionsManager.getSession(sessionId);
      this.sessionParcels = await sessionsManager.getSessionParcels(sessionId);
      this.sessionParticipants = await sessionsManager.getParticipants(sessionId);

      // بدء تتبع الحضور
      sessionsManager.startPresenceTracking(sessionId);

      // بدء الاستماع للتحديثات الفورية
      this.startSessionListeners(sessionId);

      // عرض واجهة الجلسة
      this.showSessionDetailsModal = true;

      this.showToast(this.t('msg.joined_session', { name: this.currentSession.name }), 'success');
      console.log('✅ تم الانضمام للجلسة:', sessionId);

    } catch (error) {
      console.error('❌ خطأ في الانضمام للجلسة:', error);
      this.showToast(this.t('msg.join_failed'), 'error');
    }
  },

  /**
   * مغادرة الجلسة
   */
  async leaveSession() {
    try {
      if (!this.currentSession) return;

      const sessionId = this.currentSession.id;

      // إيقاف تتبع الحضور
      if (typeof sessionsManager !== 'undefined') {
        sessionsManager.stopPresenceTracking(sessionId);
        sessionsManager.stopListening(sessionId);
      }

      // إعادة تعيين البيانات
      this.currentSession = null;
      this.sessionParcels = [];
      this.sessionParticipants = [];
      this.sessionActivity = [];
      this.showSessionDetailsModal = false;

      this.showToast(this.t('msg.left_session'), 'info');
      console.log('✅ تم مغادرة الجلسة');

    } catch (error) {
      console.error('❌ خطأ في مغادرة الجلسة:', error);
    }
  },

  /**
   * بدء الاستماع لتحديثات الجلسة
   */
  startSessionListeners(sessionId) {
    if (typeof sessionsManager === 'undefined') return;

    // الاستماع لتحديثات الجلسة
    sessionsManager.listenToSession(sessionId, (session) => {
      this.currentSession = session;
    });

    // الاستماع لتحديثات الطرود
    sessionsManager.listenToSessionParcels(sessionId, (changeType, parcel) => {
      const index = this.sessionParcels.findIndex(p => p.id === parcel.id);

      if (changeType === 'added' && index === -1) {
        this.sessionParcels.push(parcel);
        this.showSessionNotificationToast(this.t('msg.session_toast_parcel_added', { name: parcel.addedBy }));
      } else if (changeType === 'modified' && index !== -1) {
        this.sessionParcels[index] = parcel;
        this.showSessionNotificationToast(this.t('msg.session_toast_parcel_updated', { name: parcel.lastModifiedBy }));
      } else if (changeType === 'removed' && index !== -1) {
        this.sessionParcels.splice(index, 1);
      }
    });

    // الاستماع لتحديثات المشاركين
    sessionsManager.listenToParticipants(sessionId, (participants) => {
      this.sessionParticipants = participants;
      this.onlineParticipants = participants.filter(p => p.isOnline);
    });
  },

  /**
   * تحديث طرد في الجلسة
   */
  async updateSessionParcel(parcelId, updates) {
    try {
      if (!this.currentSession) return;

      if (typeof sessionsManager === 'undefined') {
        console.error('❌ مدير الجلسات غير متوفر');
        return;
      }

      // 1. تحديث الطرد في Firestore (الجلسة)
      await sessionsManager.updateSessionParcel(this.currentSession.id, parcelId, updates);
      console.log('✅ تم تحديث الطرد في الجلسة');

      // 2. تحديث الطرد في appState المحلي (الطرد الأصلي)
      // نبحث عن الطرد في القائمة المحلية باستخدام رقم التتبع
      const parcelInSession = this.sessionParcels.find(p => p.id === parcelId);
      if (parcelInSession) {
        const tracking = parcelInSession.tracking;
        const localParcelIndex = this.parcels.findIndex(p => p.tracking === tracking);
        
        if (localParcelIndex !== -1) {
          // دمج التحديثات في الطرد المحلي
          const localParcel = this.parcels[localParcelIndex];
          if (updates.status !== undefined && updates.status !== localParcel.status) {
            updates = { ...updates, statusUpdatedAt: new Date().toISOString() };
          }
          this.parcels[localParcelIndex] = { ...localParcel, ...updates };
          
          // حفظ التغييرات محلياً وفي سحابة المستخدم الخاصة
          this.saveData();
          console.log('✅ تم تحديث الطرد الأصلي محلياً');
        }
      }

    } catch (error) {
      console.error('❌ خطأ في تحديث الطرد:', error);
      this.showToast(error.message || this.t('msg.parcel_update_failed'), 'error');
    }
  },

  /**
   * قفل طرد للتعديل
   */
  async lockSessionParcel(parcelId) {
    try {
      if (!this.currentSession) return;

      if (typeof sessionsManager === 'undefined') return;

      await sessionsManager.lockParcel(this.currentSession.id, parcelId);
      this.lockedParcels[parcelId] = true;

    } catch (error) {
      console.error('❌ خطأ في قفل الطرد:', error);
    }
  },

  /**
   * فك قفل طرد
   */
  async unlockSessionParcel(parcelId) {
    try {
      if (!this.currentSession) return;

      if (typeof sessionsManager === 'undefined') return;

      await sessionsManager.unlockParcel(this.currentSession.id, parcelId);
      delete this.lockedParcels[parcelId];

    } catch (error) {
      console.error('❌ خطأ في فك قفل الطرد:', error);
    }
  },

  /**
   * دعوة مستخدم للجلسة الحالية
   */
  async inviteUserToCurrentSession() {
    try {
      if (!this.currentSession) return;

      if (!this.newInvite.email.trim()) {
        this.showToast(this.t('msg.email_required'), 'error');
        return;
      }

      if (typeof sessionsManager === 'undefined') {
        console.error('❌ مدير الجلسات غير متوفر');
        return;
      }

      await sessionsManager.inviteUser(
        this.currentSession.id,
        this.newInvite.email,
        this.newInvite.role
      );

      this.showToast(this.t('msg.invite_sent'), 'success');
      this.newInvite = { email: '', role: 'editor' };
      this.showInviteUserModal = false;

    } catch (error) {
      console.error('❌ خطأ في دعوة المستخدم:', error);
      this.showToast(this.t('msg.invite_send_failed'), 'error');
    }
  },

  /**
   * إزالة مشارك من الجلسة
   */
  async removeParticipantFromSession(userId) {
    try {
      if (!this.currentSession) return;

      if (!confirm(this.t('msg.confirm_remove_member'))) return;

      if (typeof sessionsManager === 'undefined') {
        console.error('❌ مدير الجلسات غير متوفر');
        return;
      }

      await sessionsManager.removeParticipant(this.currentSession.id, userId);
      this.showToast(this.t('msg.member_removed'), 'success');

    } catch (error) {
      console.error('❌ خطأ في إزالة المشارك:', error);
      this.showToast(error.message || this.t('msg.member_remove_failed'), 'error');
    }
  },

  /**
   * تحديث دور مشارك
   */
  async updateParticipantRole(userId, newRole) {
    try {
      if (!this.currentSession) return;

      if (typeof sessionsManager === 'undefined') {
        console.error('❌ مدير الجلسات غير متوفر');
        return;
      }

      await sessionsManager.updateParticipantRole(this.currentSession.id, userId, newRole);
      this.showToast(this.t('msg.role_updated'), 'success');

    } catch (error) {
      console.error('❌ خطأ في تحديث الدور:', error);
      this.showToast(error.message || this.t('msg.role_update_failed'), 'error');
    }
  },

  /**
   * عرض سجل النشاطات
   */
  async showSessionActivity() {
    try {
      if (!this.currentSession) return;

      if (typeof sessionsManager === 'undefined') {
        console.error('❌ مدير الجلسات غير متوفر');
        return;
      }

      this.sessionActivity = await sessionsManager.getActivityLog(this.currentSession.id);
      this.showSessionActivityLog = true;

    } catch (error) {
      console.error('❌ خطأ في جلب سجل النشاطات:', error);
      this.showToast(this.t('msg.activity_load_failed'), 'error');
    }
  },

  /**
   * عرض إحصائيات الجلسة
   */
  async showSessionStatistics() {
    try {
      if (!this.currentSession) return;

      if (typeof sessionsManager === 'undefined') {
        console.error('❌ مدير الجلسات غير متوفر');
        return;
      }

      this.sessionStats = await sessionsManager.getSessionStats(this.currentSession.id);
      this.showSessionStatsModal = true;

    } catch (error) {
      console.error('❌ خطأ في جلب الإحصائيات:', error);
      this.showToast(this.t('msg.stats_load_failed'), 'error');
    }
  },

  /**
   * إنهاء الجلسة
   */
  async endSession(sessionId) {
    try {
      if (!confirm(this.t('msg.confirm_end_session'))) return;

      if (typeof sessionsManager === 'undefined') {
        console.error('❌ مدير الجلسات غير متوفر');
        return;
      }

      await sessionsManager.updateSession(sessionId, { status: 'ended' });
      this.showToast(this.t('msg.session_ended'), 'success');
      
      if (this.currentSession && this.currentSession.id === sessionId) {
        await this.leaveSession();
      }
      
      await this.loadUserSessions();

    } catch (error) {
      console.error('❌ خطأ في إنهاء الجلسة:', error);
      this.showToast(this.t('msg.session_end_failed'), 'error');
    }
  },

  /**
   * حذف جلسة
   */
  async deleteSession(sessionId) {
    try {
      if (!confirm(this.t('msg.confirm_delete_session'))) return;

      if (typeof sessionsManager === 'undefined') {
        console.error('❌ مدير الجلسات غير متوفر');
        return;
      }

      await sessionsManager.deleteSession(sessionId);
      this.showToast(this.t('msg.session_deleted'), 'success');
      
      if (this.currentSession && this.currentSession.id === sessionId) {
        await this.leaveSession();
      }
      
      await this.loadUserSessions();

    } catch (error) {
      console.error('❌ خطأ في حذف الجلسة:', error);
      this.showToast(error.message || this.t('msg.session_delete_failed'), 'error');
    }
  },

  /**
   * عرض إشعار الجلسة
   */
  showSessionNotificationToast(message) {
    // يمكن استخدام نظام الإشعارات الموجود
    if (this.settings.notifyOnChanges !== false) {
      this.showToast(message, 'info');
    }
  },

  /**
   * الحصول على اسم الدور بالعربية
   */
  getRoleNameAr(role) {
    const roles = {
      'owner': this.t('role.owner'),
      'admin': this.t('role.admin'),
      'editor': this.t('role.editor'),
      'viewer': this.t('role.viewer')
    };
    return roles[role] || role;
  },

  /**
   * الحصول على لون الدور
   */
  getRoleColor(role) {
    const colors = {
      'owner': 'text-purple-600',
      'admin': 'text-blue-600',
      'editor': 'text-green-600',
      'viewer': 'text-gray-600'
    };
    return colors[role] || 'text-gray-600';
  },

  /**
   * التحقق من الصلاحية
   */
  canEditSession() {
    if (!this.currentSession || !this.currentUser) return false;
    const myParticipant = this.sessionParticipants.find(p => p.uid === this.currentUser.uid);
    return myParticipant && ['owner', 'admin', 'editor'].includes(myParticipant.role);
  },

  /**
   * التحقق من صلاحية الإدارة
   */
  canManageSession() {
    if (!this.currentSession || !this.currentUser) return false;
    const myParticipant = this.sessionParticipants.find(p => p.uid === this.currentUser.uid);
    return myParticipant && ['owner', 'admin'].includes(myParticipant.role);
  },

  /**
   * تنسيق وقت النشاط
   */
  formatActivityTime(timestamp) {
    if (!timestamp) return '';
    const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
    const now = new Date();
    const diff = now - date;
    
    if (diff < 60000) return this.t('time.now');
    if (diff < 3600000) return this.t('time.minutes_ago', { count: Math.floor(diff / 60000) });
    if (diff < 86400000) return this.t('time.hours_ago', { count: Math.floor(diff / 3600000) });
    return this.t('time.days_ago', { count: Math.floor(diff / 86400000) });
  },
};

// Expose for older scripts that expect a global variable
if (typeof window !== 'undefined') window.appMethods = appMethods;
