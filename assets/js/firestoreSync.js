const firestoreSync = {
    _saveTimeout: null,
    _debounceMs: 500,
    _maxRetries: 10,
    _retryCount: 0,
    _initialLoadDone: false,  // منع الكتابة قبل اكتمال أول تحميل
    _settingsSaveQueue: Promise.resolve(),
    _settingsDeletedSentinel: '__swipex_deleted_setting_v1__',
    _settingsNeedsOverlayRebase: false,
    _settingsOverlayKeys: [],
    _archiveSearchIndexVersion: 2,

    // تخطي التحميل الأولي (يستخدم عند العمل داخل جلسة تعاونية)
    skipInitialLoadCheck() {
        this._initialLoadDone = true;
        console.log('🔓 تم تخطي فحص التحميل الأولي للعمل في الجلسة');
    },

    getUid() {
        try {
            return firebase.auth().currentUser?.uid || null;
        } catch (e) {
            console.error('firestoreSync.getUid:', e);
            return null;
        }
    },

    isAvailable() {
        return !!(window.db && firebase.auth().currentUser);
    },

    _docRef(collection) {
        const uid = this.getUid();
        if (!uid || !window.db) return null;
        return window.db.collection('users').doc(uid).collection('data').doc(collection);
    },

    // تحديث حالة syncStatus
    updateSyncStatus(status) {
        if (window.appState) {
            window.appState.syncStatus = status;
            console.log('syncStatus updated to:', status);
        }
    },

    // ============ Save Methods ============

    async saveParcels(parcels, { silent = false } = {}) {
        if (!this._initialLoadDone) {
            console.log('⏳ في انتظار اكتمال التحميل الأولي - تأجيل الحفظ');
            return false;
        }
        if (!silent) this.updateSyncStatus('syncing');
        
        try {
            const ref = this._docRef('parcels');
            if (!ref) {
                if (!silent) this.updateSyncStatus('error');
                return false;
            }
            await ref.set({
                data: JSON.stringify(parcels),
                updatedAt: firebase.firestore.FieldValue.serverTimestamp()
            }, { merge: true });
            
            this._retryCount = 0;
            if (!silent) this.updateSyncStatus(navigator.onLine ? 'synced' : 'offline');
            console.log('✓ تم حفظ الطرود في Firestore بنجاح');
            return true;
        } catch (e) {
            console.error('❌ فشل حفظ الطرود:', e.message);
            if (!silent) this.updateSyncStatus('error');
            
            if (navigator.onLine && this._retryCount < this._maxRetries) {
                this._retryCount++;
                console.log(`🔄 إعادة محاولة الحفظ (محاولة ${this._retryCount}/${this._maxRetries})...`);
                setTimeout(() => {
                    const currentParcels = window.appState ? window.appState.parcels : parcels;
                    this.saveParcels(currentParcels, { silent: true });
                }, Math.min(this._retryCount * 2000, 10000));
            }
            return false;
        }
    },

    saveSettings(settings, changedKeys) {
        const keysToSave = Array.isArray(changedKeys) ? changedKeys : Object.keys(settings || {});
        if (!keysToSave.length) return Promise.resolve(true);
        const save = async () => {
            this.updateSyncStatus('syncing');
            try {
                const ref = this._docRef('settings');
                if (!ref || !window.db) {
                    this.updateSyncStatus('error');
                    return false;
                }
                const settingsObject = settings && typeof settings === 'object' ? settings : {};
                const keysToWrite = new Set(keysToSave);
                if (this._settingsNeedsOverlayRebase) {
                    Object.keys(settingsObject).forEach((key) => keysToWrite.add(key));
                    this._settingsOverlayKeys.forEach((key) => keysToWrite.add(key));
                }
                const settingsPatch = {};
                keysToWrite.forEach((key) => {
                    const serialized = Object.prototype.hasOwnProperty.call(settingsObject, key)
                        ? JSON.stringify(settingsObject[key])
                        : undefined;
                    settingsPatch[key] = serialized === undefined
                        ? this._settingsDeletedSentinel
                        : serialized;
                });
                const writeTimestamp = firebase.firestore.FieldValue.serverTimestamp();
                await ref.set({
                    data: JSON.stringify(settingsObject),
                    settingsV2: settingsPatch,
                    updatedAt: writeTimestamp,
                    settingsV2UpdatedAt: writeTimestamp
                }, { merge: true });
                this._settingsNeedsOverlayRebase = false;
                this._settingsOverlayKeys = Array.from(keysToWrite);
                this.updateSyncStatus(navigator.onLine ? 'synced' : 'offline');
                return true;
            } catch (e) {
                console.error('firestoreSync.saveSettings:', e);
                this.updateSyncStatus('error');
                return false;
            }
        };
        this._settingsSaveQueue = this._settingsSaveQueue.catch(() => false).then(save);
        return this._settingsSaveQueue;
    },

    parseSettingsDocument(documentData) {
        const raw = documentData && documentData.data;
        const settings = raw ? JSON.parse(raw) : {};
        const overrides = documentData && documentData.settingsV2;
        if (overrides && typeof overrides === 'object') {
            const keys = Object.keys(overrides);
            const timestampParts = (value) => {
                if (value && Number.isFinite(value.seconds)) {
                    return [value.seconds, value.nanoseconds || 0];
                }
                const millis = value && typeof value.toMillis === 'function'
                    ? value.toMillis()
                    : new Date(value).getTime();
                return Number.isFinite(millis)
                    ? [Math.floor(millis / 1000), Math.floor((millis % 1000) * 1000000)]
                    : null;
            };
            const updated = timestampParts(documentData.updatedAt);
            const overlayUpdated = timestampParts(documentData.settingsV2UpdatedAt);
            const overlayIsStale = keys.length > 0 && (
                !overlayUpdated ||
                (updated && (updated[0] > overlayUpdated[0] ||
                    (updated[0] === overlayUpdated[0] && updated[1] > overlayUpdated[1])))
            );
            this._settingsNeedsOverlayRebase = !!overlayIsStale;
            this._settingsOverlayKeys = keys;
            if (!overlayIsStale) {
                keys.forEach((key) => {
                    const value = overrides[key];
                    if (value === this._settingsDeletedSentinel) {
                        delete settings[key];
                    } else {
                        settings[key] = JSON.parse(value);
                    }
                });
            }
        } else {
            this._settingsNeedsOverlayRebase = false;
            this._settingsOverlayKeys = [];
        }
        return settings;
    },

    async saveArchive(archive) {
        try {
            const ref = this._docRef('archive');
            if (!ref) return false;
            await ref.set({
                data: JSON.stringify(archive),
                updatedAt: firebase.firestore.FieldValue.serverTimestamp()
            }, { merge: true });
            return true;
        } catch (e) {
            console.error('firestoreSync.saveArchive:', e);
            return false;
        }
    },

    async saveTasks(tasks) {
        try {
            const ref = this._docRef('tasks');
            if (!ref) return false;
            await ref.set({
                data: JSON.stringify(tasks),
                updatedAt: firebase.firestore.FieldValue.serverTimestamp()
            }, { merge: true });
            return true;
        } catch (e) {
            console.error('firestoreSync.saveTasks:', e);
            return false;
        }
    },

    // ============ Load Methods ============

    async loadParcels() {
        this.updateSyncStatus('syncing');
        
        try {
            const ref = this._docRef('parcels');
            if (!ref) {
                this.updateSyncStatus('idle');
                return [];
            }
            
            const snap = await ref.get();
            if (!snap.exists) {
                console.log('⚠ لم يتم العثور على طرود في Firestore');
                this._initialLoadDone = true;
                this.updateSyncStatus('idle');
                return [];
            }
            
            const raw = snap.data().data;
            const parcels = raw ? JSON.parse(raw) : [];
            console.log('✓ تم تحميل', parcels.length, 'طرد من Firestore');
            this._initialLoadDone = true;
            this.updateSyncStatus('synced');
            return parcels;
        } catch (e) {
            console.error('❌ خطأ في تحميل الطرود:', e);
            this.updateSyncStatus('error');
            return [];
        }
    },

    async loadSettings() {
        try {
            const ref = this._docRef('settings');
            if (!ref) return null;
            
            const snap = await ref.get();
            if (snap.exists) {
                const settings = this.parseSettingsDocument(snap.data());
                if (Object.keys(settings).length) {
                    console.log('✓ تم تحميل الإعدادات من Firestore');
                    return settings;
                }
            }
            
            console.log('⚠ لم يتم العثور على إعدادات في Firestore');
            return null;
        } catch (e) {
            console.error('firestoreSync.loadSettings:', e);
            return null;
        }
    },

    async loadArchive() {
        try {
            const ref = this._docRef('archive');
            if (!ref) return null;
            
            const snap = await ref.get();
            if (snap.exists) {
                const raw = snap.data().data;
                const archive = raw ? JSON.parse(raw) : null;
                if (archive) {
                    console.log('✓ تم تحميل الأرشيف من Firestore');
                    return archive;
                }
            }
            
            console.log('⚠ لم يتم العثور على أرشيف في Firestore');
            return null;
        } catch (e) {
            console.error('firestoreSync.loadArchive:', e);
            return null;
        }
    },

    async loadTasks() {
        try {
            // تحميل المهام من Firestore فقط
            const ref = this._docRef('tasks');
            if (!ref) return null;
            const snap = await ref.get();
            if (!snap.exists) return null;
            const raw = snap.data().data;
            return raw ? JSON.parse(raw) : null;
        } catch (e) {
            console.error('firestoreSync.loadTasks:', e);
            return null;
        }
    },

    async saveAll(data) {
        if (!this.isAvailable()) return false;
        if (!this._initialLoadDone) {
            console.log('⏳ في انتظار اكتمال التحميل الأولي - تأجيل الحفظ');
            return false;
        }
        try {
            const results = await Promise.all([
                data.parcels !== undefined ? this.saveParcels(data.parcels) : true,
                data.settings !== undefined ? this.saveSettings(data.settings, data.settingsKeys) : true,
                data.archive !== undefined ? this.saveArchive(data.archive) : true,
                data.tasks !== undefined ? this.saveTasks(data.tasks) : true
            ]);
            const allOk = results.every(r => r);
            if (allOk) {
                const collections = [];
                if (data.parcels !== undefined) collections.push('parcels');
                if (data.settings !== undefined) collections.push('settings');
                if (data.archive !== undefined) collections.push('archive');
                if (data.tasks !== undefined) collections.push('tasks');
                if (collections.length > 0) {
                    await this.updateMetadata(collections);
                }
            }
            return allOk;
        } catch (e) {
            console.error('firestoreSync.saveAll:', e);
            return false;
        }
    },

    async loadAll({ includeArchive = false } = {}) {
        if (!this.isAvailable()) {
            console.log('Firestore غير متاح - سيتم التحميل محلياً');
            return null;
        }
        
        try {
            console.log('بدء تحميل البيانات من السحابة...');
            const [parcels, settings, archive, tasks] = await Promise.all([
                this.loadParcels(),
                this.loadSettings(),
                includeArchive ? this.loadArchive() : Promise.resolve(null),
                this.loadTasks()
            ]);
            
            console.log('تم تحميل البيانات من السحابة');
            return { parcels, settings, archive, tasks };
        } catch (e) {
            console.error('خطأ في loadAll:', e);
            return null;
        }
    },

    // ============ Load Cloud Metadata (Timestamps) ============
    async loadCloudMetadata() {
        if (!this.isAvailable()) {
            return null;
        }
        
        try {
            const uid = this.getUid();
            const metadataRef = window.db.collection('users').doc(uid).collection('data').doc('_metadata');
            const snap = await metadataRef.get();
            
            if (!snap.exists) {
                console.log('⚠ لا توجد metadata في السحابة');
                return null;
            }
            
            const metadata = snap.data();
            console.log('✓ تم تحميل metadata من السحابة:', {
                parcelsUpdatedAt: metadata.parcelsUpdatedAt?.toMillis?.() || 0,
                settingsUpdatedAt: metadata.settingsUpdatedAt?.toMillis?.() || 0,
                archiveUpdatedAt: metadata.archiveUpdatedAt?.toMillis?.() || 0,
                tasksUpdatedAt: metadata.tasksUpdatedAt?.toMillis?.() || 0
            });
            return metadata;
        } catch (e) {
            console.error('خطأ في تحميل metadata:', e);
            return null;
        }
    },

    // تحديث metadata (يتم استدعاؤه عند الحفظ)
    async updateMetadata(updatedCollections) {
        if (!this.isAvailable()) return false;
        
        try {
            const uid = this.getUid();
            const metadataRef = window.db.collection('users').doc(uid).collection('data').doc('_metadata');
            
            const updateData = {};
            if (updatedCollections.includes('parcels')) {
                updateData.parcelsUpdatedAt = firebase.firestore.FieldValue.serverTimestamp();
            }
            if (updatedCollections.includes('settings')) {
                updateData.settingsUpdatedAt = firebase.firestore.FieldValue.serverTimestamp();
            }
            if (updatedCollections.includes('archive')) {
                updateData.archiveUpdatedAt = firebase.firestore.FieldValue.serverTimestamp();
            }
            if (updatedCollections.includes('tasks')) {
                updateData.tasksUpdatedAt = firebase.firestore.FieldValue.serverTimestamp();
            }
            
            await metadataRef.set(updateData, { merge: true });
            return true;
        } catch (e) {
            console.error('خطأ في تحديث metadata:', e);
            return false;
        }
    },

    scheduleSave(data, callback) {
        if (this._saveTimeout) clearTimeout(this._saveTimeout);
        this._saveTimeout = setTimeout(async () => {
            const result = await this.saveAll(data);
            this._saveTimeout = null;
            if (callback) callback(result);
        }, this._debounceMs);
    },

    // ============ V2 Incremental Sync Methods ============

    async pushDirtyParcels(dirtySet, getParcelById) {
        if (!dirtySet.size) return true;
        const uid = this.getUid();
        if (!uid) return false;
        const ids = Array.from(dirtySet);
        const chunks = [];
        for (let i = 0; i < ids.length; i += 450) chunks.push(ids.slice(i, i + 450));
        try {
            for (const chunk of chunks) {
                const batch = window.db.batch();
                chunk.forEach(tracking => {
                    const ref = window.db.collection('users').doc(uid).collection('parcels_v2').doc(tracking);
                    const parcel = getParcelById(tracking);
                    if (parcel) {
                        batch.set(ref, { ...parcel, updatedAt: firebase.firestore.FieldValue.serverTimestamp(), deleted: false }, { merge: true });
                    } else {
                        batch.set(ref, { deleted: true, deletedAt: firebase.firestore.FieldValue.serverTimestamp(), updatedAt: firebase.firestore.FieldValue.serverTimestamp() }, { merge: true });
                    }
                });
                await batch.commit();
            }
            dirtySet.clear();
            return true;
        } catch (e) {
            console.error('pushDirtyParcels:', e);
            return false;
        }
    },

    async pushDirtyArchiveEntries(dirtySet, getArchiveEntryById) {
        if (!dirtySet.size) return true;
        const uid = this.getUid();
        if (!uid) return false;
        const ids = Array.from(dirtySet);
        const chunks = [];
        for (let i = 0; i < ids.length; i += 450) chunks.push(ids.slice(i, i + 450));
        try {
            for (const chunk of chunks) {
                const batch = window.db.batch();
                chunk.forEach(tracking => {
                    const ref = window.db.collection('users').doc(uid).collection('archive_v2').doc(tracking);
                    const entry = getArchiveEntryById(tracking);
                    batch.set(ref, {
                        ...entry,
                        ...this.getArchiveIndexFields(tracking, entry),
                        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
                    }, { merge: true });
                });
                await batch.commit();
            }
            dirtySet.clear();
            return true;
        } catch (e) {
            console.error('pushDirtyArchiveEntries:', e);
            return false;
        }
    },

    async pullChangedParcels(sinceMillis) {
        const uid = this.getUid();
        if (!uid) return [];
        let query = window.db.collection('users').doc(uid).collection('parcels_v2');
        if (sinceMillis) {
            query = query.where('updatedAt', '>', firebase.firestore.Timestamp.fromMillis(sinceMillis));
        }
        const snap = await query.get();
        return snap.docs.map(d => ({ tracking: d.id, ...d.data() }));
    },

    async pullChangedArchive(sinceMillis) {
        const uid = this.getUid();
        if (!uid) return [];
        let query = window.db.collection('users').doc(uid).collection('archive_v2');
        if (sinceMillis) {
            query = query.where('updatedAt', '>', firebase.firestore.Timestamp.fromMillis(sinceMillis));
        }
        const snap = await query.get();
        return snap.docs.map(d => ({ tracking: d.id, ...d.data() }));
    },

    listenToParcelsV2(onChange) {
        const uid = this.getUid();
        if (!uid) return () => {};
        return window.db.collection('users').doc(uid).collection('parcels_v2')
            .onSnapshot(snap => {
                snap.docChanges().forEach(change => onChange(change.doc.id, change.doc.data(), change.type));
            }, e => console.error('listenToParcelsV2:', e));
    },

    listenToArchiveV2(onChange) {
        const uid = this.getUid();
        if (!uid) return () => {};
        return window.db.collection('users').doc(uid).collection('archive_v2')
            .onSnapshot(snap => {
                snap.docChanges().forEach(change => onChange(change.doc.id, change.doc.data(), change.type));
            }, e => console.error('listenToArchiveV2:', e));
    },

    getArchiveLatest(entry) {
        if (!entry) return null;
        if (entry.latest && typeof entry.latest === 'object') return entry.latest;
        const events = Array.isArray(entry.events) ? entry.events : Array.isArray(entry) ? entry : [entry];
        return events.filter(Boolean).reduce((latest, event) => {
            if (!latest) return event;
            return new Date(event.lastUpdate || event.statusUpdatedAt || 0) >
                new Date(latest.lastUpdate || latest.statusUpdatedAt || 0) ? event : latest;
        }, null);
    },

    compareArchiveItems(left, right) {
        const getSortAt = (item) => {
            const indexed = Number(item && item.archiveSortAt);
            if (Number.isFinite(indexed) && indexed !== 0) return indexed;
            const timestamp = new Date(item && (item.lastUpdate || item.statusUpdatedAt) || 0).getTime();
            return Number.isFinite(timestamp) ? timestamp : 0;
        };
        const timeDifference = getSortAt(right) - getSortAt(left);
        if (timeDifference) return timeDifference;
        const leftTracking = String(left && left.tracking || '');
        const rightTracking = String(right && right.tracking || '');
        return leftTracking === rightTracking ? 0 : (leftTracking > rightTracking ? -1 : 1);
    },

    normalizeArchiveSearchText(value) {
        return String(value || '')
            .normalize('NFKC')
            .toLocaleLowerCase()
            .replace(/[\u064B-\u065F\u0670\u06D6-\u06ED]/g, '')
            .replace(/\s+/g, ' ')
            .trim();
    },

    getArchiveSearchQuery(search) {
        const raw = String(search || '').trim();
        return this.normalizeArchiveSearchText(raw)
            .split(/\s+/)
            .map((term) => /^[\d()+.-]+$/.test(term) ? term.replace(/\D/g, '') : term)
            .filter(Boolean)
            .join(' ');
    },

    getArchiveSearchFields(tracking, entry) {
        const latest = this.getArchiveLatest(entry) || {};
        const events = Array.isArray(entry && entry.events) ? entry.events : [latest];
        const fields = [
            tracking,
            String(tracking || '').replace(/\D/g, ''),
            latest.receiver,
            latest.phone,
            latest.phone2,
        ];
        const phoneValues = [latest.phone, latest.phone2];
        events.forEach((event) => {
            if (!event) return;
            fields.push(event.receiver, event.phone, event.phone2);
            phoneValues.push(event.phone, event.phone2);
        });
        const subTrackings = Array.isArray(latest.subTrackings) ? latest.subTrackings : [];
        subTrackings.forEach((item) => fields.push(item && (item.tracking || item.pin)));
        let notesLength = 0;
        if (latest.notes) {
            const latestNote = String(latest.notes);
            fields.push(latestNote.slice(0, 5000));
            notesLength = Math.min(latestNote.length, 5000);
        }
        events.forEach((event) => {
            if (!event || notesLength >= 5000) return;
            const note = String(event.notes || '');
            const remaining = 5000 - notesLength;
            if (note.length) {
                fields.push(note.slice(0, remaining));
                notesLength += Math.min(note.length, remaining);
            }
        });
        phoneValues.forEach((phone) => fields.push(String(phone || '').replace(/\D/g, '')));
        return fields
            .map((value) => this.normalizeArchiveSearchText(value))
            .filter(Boolean);
    },

    getArchiveSearchPrefixes(tracking, entry) {
        const latest = this.getArchiveLatest(entry) || {};
        const fields = [
            tracking,
            String(tracking || '').replace(/\D/g, ''),
            latest.receiver,
            latest.phone,
            latest.phone2,
            String(latest.phone || '').replace(/\D/g, ''),
            String(latest.phone2 || '').replace(/\D/g, ''),
            ...(Array.isArray(latest.subTrackings)
                ? latest.subTrackings.map((item) => item && (item.tracking || item.pin))
                : []),
        ];
        const prefixes = new Set();
        fields.forEach((value) => {
            const text = this.normalizeArchiveSearchText(value);
            if (!text) return;
            [text, ...text.split(/\s+/)].forEach((part) => {
                for (let length = 1; length <= Math.min(part.length, 32); length += 1) {
                    prefixes.add(part.slice(0, length));
                }
                prefixes.add(part);
            });
        });
        this.normalizeArchiveSearchText(latest.notes || '')
            .split(/\s+/)
            .filter(Boolean)
            .slice(0, 256)
            .forEach((word) => {
                for (let length = 1; length <= Math.min(word.length, 32); length += 1) {
                    prefixes.add(word.slice(0, length));
                }
                prefixes.add(word);
            });
        return Array.from(prefixes);
    },

    getArchiveSearchTrigrams(tracking, entry) {
        const trigrams = new Set();
        for (const field of this.getArchiveSearchFields(tracking, entry)) {
            if (trigrams.size >= 7000) break;
            const characters = Array.from(field);
            for (let index = 0; index <= characters.length - 3; index += 1) {
                trigrams.add(characters.slice(index, index + 3).join(''));
            }
        }
        return Array.from(trigrams);
    },

    archiveSearchMatches(tracking, entry, search) {
        const query = this.getArchiveSearchQuery(search);
        if (!query) return true;
        const terms = query.split(/\s+/).filter(Boolean);
        const fields = this.getArchiveSearchFields(tracking, entry);
        const prefixes = this.getArchiveSearchPrefixes(tracking, entry);
        return terms.every((term) => {
            if (Array.from(term).length < 3) return prefixes.some((prefix) => prefix.startsWith(term));
            return fields.some((field) => field.includes(term));
        });
    },

    getArchiveIndexFields(tracking, entry) {
        const latest = this.getArchiveLatest(entry) || {};
        const timestamp = new Date(latest.lastUpdate || latest.statusUpdatedAt || 0).getTime();
        return {
            archiveSortAt: Number.isFinite(timestamp) ? timestamp : 0,
            searchPrefixes: this.getArchiveSearchPrefixes(tracking, entry),
            searchTrigrams: this.getArchiveSearchTrigrams(tracking, entry),
            searchIndexVersion: this._archiveSearchIndexVersion,
        };
    },

    async loadArchiveIndexMetadata() {
        const uid = this.getUid();
        if (!uid || !window.db) throw new Error('لا يوجد اتصال بحساب Firestore');
        const root = window.db.collection('users').doc(uid);
        const markerRef = root.collection('_syncMeta').doc('archiveIndexV1');
        const marker = await markerRef.get();
        const searchMarker = await root.collection('_syncMeta').doc('archiveSearchIndexV2').get();
        return {
            ...(marker.exists ? marker.data() : {}),
            searchIndexReady: searchMarker.exists && searchMarker.data().ready === true,
            searchIndexProcessed: searchMarker.exists ? searchMarker.data().processed || 0 : 0,
        };
    },

    async backfillArchiveSearchIndexBatch(batchSize = 50) {
        const uid = this.getUid();
        if (!uid || !window.db) throw new Error('لا يوجد اتصال بحساب Firestore');
        const root = window.db.collection('users').doc(uid);
        const archive = root.collection('archive_v2');
        const markerRef = root.collection('_syncMeta').doc('archiveSearchIndexV2');
        const owner = this.getDeviceId();
        const now = Date.now();
        const acquired = await window.db.runTransaction(async (transaction) => {
            const snapshot = await transaction.get(markerRef);
            const marker = snapshot.exists ? snapshot.data() : {};
            if (marker.ready === true) return { ready: true, cursor: null, processed: marker.processed || 0 };
            if (marker.leaseUntil > now && marker.leaseOwner !== owner) {
                return { ready: false, locked: true, cursor: null, processed: marker.processed || 0 };
            }
            transaction.set(markerRef, {
                leaseOwner: owner,
                leaseUntil: now + 60000,
                ready: false,
                version: this._archiveSearchIndexVersion,
            }, { merge: true });
            return {
                ready: false,
                locked: false,
                cursor: marker.cursor || null,
                processed: marker.processed || 0,
            };
        });
        if (acquired.ready || acquired.locked) return acquired;

        let query = archive.orderBy(firebase.firestore.FieldPath.documentId()).limit(batchSize);
        if (acquired.cursor) query = query.startAfter(acquired.cursor);
        const snapshot = await query.get();
        if (!snapshot.docs.length) {
            await markerRef.set({
                ready: true,
                completedAt: firebase.firestore.FieldValue.serverTimestamp(),
                leaseOwner: null,
                leaseUntil: 0,
                version: this._archiveSearchIndexVersion,
            }, { merge: true });
            return { ready: true, locked: false, processed: acquired.processed };
        }

        const batch = window.db.batch();
        snapshot.docs.forEach((document) => {
            const entry = document.data();
            const indexFields = this.getArchiveIndexFields(document.id, entry);
            batch.set(document.ref, {
                archiveSortAt: indexFields.archiveSortAt,
                searchTrigrams: indexFields.searchTrigrams,
                searchIndexVersion: this._archiveSearchIndexVersion,
            }, { merge: true });
        });
        const processed = acquired.processed + snapshot.docs.length;
        batch.set(markerRef, {
            cursor: snapshot.docs[snapshot.docs.length - 1].id,
            processed,
            ready: false,
            leaseOwner: null,
            leaseUntil: 0,
            version: this._archiveSearchIndexVersion,
        }, { merge: true });
        await batch.commit();
        return { ready: false, locked: false, processed };
    },

    async loadArchivePage({ pageSize = 30, cursor = null, search = '' } = {}) {
        const uid = this.getUid();
        if (!uid || !window.db) return { items: [], cursor: null, hasMore: false, index: null };
        let index = null;
        try {
            index = await this.loadArchiveIndexMetadata();
        } catch (error) {
            console.warn('تعذر تحميل بيانات فهرس الأرشيف؛ سيستمر التحميل دونها:', error);
        }
        let query = window.db.collection('users').doc(uid).collection('archive_v2');
        const searchText = this.getArchiveSearchQuery(search);
        const searchTerms = searchText.split(/\s+/).filter(Boolean);
        const longTerm = searchTerms.find((term) => Array.from(term).length >= 3);
        if (longTerm && index && index.searchIndexReady) {
            query = query.where('searchTrigrams', 'array-contains', Array.from(longTerm).slice(0, 3).join(''));
        } else if (searchTerms.length && !longTerm) {
            query = query.where('searchPrefixes', 'array-contains', searchTerms[0]);
        }
        query = query.orderBy('archiveSortAt', 'desc')
            .orderBy(firebase.firestore.FieldPath.documentId(), 'desc')
            .limit(pageSize);
        if (cursor) query = query.startAfter(cursor.archiveSortAt, cursor.tracking);
        const snapshot = await query.get();
        const items = snapshot.docs
            .map((document) => ({ tracking: document.id, ...document.data() }))
            .filter((entry) => !entry.deleted);
        return {
            items,
            cursor: snapshot.docs.length
                ? {
                    archiveSortAt: snapshot.docs[snapshot.docs.length - 1].get('archiveSortAt') || 0,
                    tracking: snapshot.docs[snapshot.docs.length - 1].id,
                }
                : null,
            hasMore: snapshot.docs.length === pageSize,
            index,
        };
    },

    async loadArchiveEntry(tracking) {
        const uid = this.getUid();
        if (!uid || !window.db || !tracking) return null;
        const snapshot = await window.db.collection('users').doc(uid)
            .collection('archive_v2').doc(tracking).get();
        if (!snapshot.exists) return null;
        const entry = snapshot.data();
        return entry.deleted ? null : { tracking: snapshot.id, ...entry };
    },

    async loadArchiveEntriesForTrackings(trackings) {
        const uid = this.getUid();
        if (!uid || !window.db || !trackings.length) return [];
        const collection = window.db.collection('users').doc(uid).collection('archive_v2');
        const results = [];
        for (let index = 0; index < trackings.length; index += 30) {
            const chunk = trackings.slice(index, index + 30).filter(Boolean);
            if (!chunk.length) continue;
            const snapshot = await collection
                .where(firebase.firestore.FieldPath.documentId(), 'in', chunk)
                .get();
            snapshot.docs.forEach((document) => {
                const data = document.data();
                if (!data.deleted) results.push({ tracking: document.id, ...data });
            });
        }
        return results;
    },

    async appendArchiveEvent(tracking, event) {
        const uid = this.getUid();
        if (!uid || !window.db || !tracking || !event || !event.eventId) return false;
        const root = window.db.collection('users').doc(uid);
        const ref = root.collection('archive_v2').doc(tracking);
        const latestRef = root.collection('_syncMeta').doc('archiveIndexV1');
        try {
            await window.db.runTransaction(async (transaction) => {
                const snapshot = await transaction.get(ref);
                const existing = snapshot.exists ? snapshot.data() : {};
                const events = Array.isArray(existing.events) ? existing.events.filter(Boolean) : [];
                if (!events.some((item) => item.eventId === event.eventId)) events.push(event);
                events.sort((left, right) =>
                    new Date(right.lastUpdate || right.statusUpdatedAt || 0) -
                    new Date(left.lastUpdate || left.statusUpdatedAt || 0),
                );
                const latest = events[0] || event;
                const entry = { events, latest };
                transaction.set(ref, {
                    ...entry,
                    ...this.getArchiveIndexFields(tracking, entry),
                    deleted: false,
                    updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
                }, { merge: true });
            });

            const latest = this.getArchiveLatest({ events: [event] }) || {};
            const metadata = {};
            if (latest.municipality) {
                metadata.municipalities = firebase.firestore.FieldValue.arrayUnion(String(latest.municipality));
            }
            if (latest.tag) metadata.tags = firebase.firestore.FieldValue.arrayUnion(String(latest.tag));
            if (Object.keys(metadata).length) await latestRef.set(metadata, { merge: true });
            return true;
        } catch (error) {
            console.error('firestoreSync.appendArchiveEvent:', error);
            return false;
        }
    },

    async findArchivesByPhone(phones, excludeTracking = '') {
        const uid = this.getUid();
        if (!uid || !window.db) return [];
        const collection = window.db.collection('users').doc(uid).collection('archive_v2');
        const seen = new Map();
        const uniquePhones = Array.from(new Set((phones || []).filter(Boolean).map(String)));
        for (const field of ['latest.phone', 'latest.phone2']) {
            for (let offset = 0; offset < uniquePhones.length; offset += 10) {
                const phoneChunk = uniquePhones.slice(offset, offset + 10);
                let cursor = null;
                for (;;) {
                    let query = collection.where(
                        field,
                        phoneChunk.length === 1 ? '==' : 'in',
                        phoneChunk.length === 1 ? phoneChunk[0] : phoneChunk,
                    ).orderBy(firebase.firestore.FieldPath.documentId()).limit(100);
                    if (cursor) query = query.startAfter(cursor);
                    const snapshot = await query.get();
                    snapshot.docs.forEach((document) => {
                        const data = document.data();
                        if (document.id !== excludeTracking && !data.deleted) {
                            seen.set(document.id, { tracking: document.id, ...data });
                        }
                    });
                    if (snapshot.size < 100) break;
                    cursor = snapshot.docs[snapshot.docs.length - 1];
                }
            }
        }
        return Array.from(seen.values()).sort((left, right) =>
            (right.archiveSortAt || 0) - (left.archiveSortAt || 0),
        );
    },

    async writeArchiveEntries(entries) {
        const uid = this.getUid();
        if (!uid || !window.db || !Array.isArray(entries) || !entries.length) return false;
        try {
            for (let index = 0; index < entries.length; index += 100) {
                const batch = window.db.batch();
                entries.slice(index, index + 100).forEach(({ tracking, entry }) => {
                    const ref = window.db.collection('users').doc(uid).collection('archive_v2').doc(tracking);
                    batch.set(ref, {
                        ...entry,
                        ...this.getArchiveIndexFields(tracking, entry),
                        deleted: false,
                        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
                    }, { merge: true });
                });
                await batch.commit();
            }
            const metadataRef = window.db.collection('users').doc(uid)
                .collection('_syncMeta').doc('archiveIndexV1');
            const municipalities = Array.from(new Set(entries.map(({ entry }) =>
                this.getArchiveLatest(entry)?.municipality).filter(Boolean).map(String)));
            const tags = Array.from(new Set(entries.map(({ entry }) =>
                this.getArchiveLatest(entry)?.tag).filter(Boolean).map(String)));
            const metadata = {};
            if (municipalities.length) {
                metadata.municipalities = firebase.firestore.FieldValue.arrayUnion(...municipalities);
            }
            if (tags.length) metadata.tags = firebase.firestore.FieldValue.arrayUnion(...tags);
            if (Object.keys(metadata).length) await metadataRef.set(metadata, { merge: true });
            return true;
        } catch (error) {
            console.error('firestoreSync.writeArchiveEntries:', error);
            return false;
        }
    },

    // ============ V2 Paginated Load (قراءة تدريجية) ============

    // قراءة صفحة واحدة (مرتبة حسب documentId) من مجموعة V2
    async _loadV2Page(collection, pageSize = 250, lastDocSnapshot = null) {
        const uid = this.getUid();
        if (!uid || !window.db) return { items: [], lastDoc: null, hasMore: false };
        try {
            let query = window.db.collection('users').doc(uid).collection(collection)
                .orderBy(firebase.firestore.FieldPath.documentId())
                .limit(pageSize);
            if (lastDocSnapshot) query = query.startAfter(lastDocSnapshot);
            const snap = await query.get();
            const items = snap.docs.map(d => ({ tracking: d.id, ...d.data() }));
            const lastDoc = snap.docs.length ? snap.docs[snap.docs.length - 1] : null;
            return { items, lastDoc, hasMore: lastDoc !== null };
        } catch (e) {
            console.error(`_loadV2Page(${collection}):`, e);
            return { items: [], lastDoc: null, hasMore: false };
        }
    },

    async loadParcelsV2Page(pageSize = 250, lastDocSnapshot = null) {
        return this._loadV2Page('parcels_v2', pageSize, lastDocSnapshot);
    },

    async loadArchiveV2Page(pageSize = 250, lastDocSnapshot = null) {
        return this._loadV2Page('archive_v2', pageSize, lastDocSnapshot);
    },

    // قراءة كل السجلات صفحة تلو صفحة مع تحديث تدريجي عبر onPage(items)
    async _loadAllV2Pages(collection, onPage) {
        let lastDoc = null;
        let total = 0;
        try {
            for (;;) {
                const { items, lastDoc: ld, hasMore } = await this._loadV2Page(collection, 250, lastDoc);
                if (items.length) {
                    total += items.length;
                    if (typeof onPage === 'function') onPage(items);
                }
                if (!hasMore || !ld) break;
                lastDoc = ld;
            }
            return total;
        } catch (e) {
            console.error(`_loadAllV2Pages(${collection}):`, e);
            return total;
        }
    },

    async loadAllParcelsV2({ onPage } = {}) {
        return this._loadAllV2Pages('parcels_v2', onPage);
    },

    async loadAllArchiveV2({ onPage } = {}) {
        return this._loadAllV2Pages('archive_v2', onPage);
    },

    // ============ Device Sync Meta (_syncMeta/{deviceId}) ============

    // معرّف ثابت للجهاز (uuid) محفوظ في localStorage['swipex_device_id']
    getDeviceId() {
        try {
            let id = localStorage.getItem('swipex_device_id');
            if (!id) {
                id = (typeof crypto !== 'undefined' && crypto.randomUUID)
                    ? crypto.randomUUID()
                    : 'dev_' + Date.now() + '_' + Math.random().toString(36).slice(2, 11);
                localStorage.setItem('swipex_device_id', id);
            }
            return id;
        } catch (e) {
            console.error('firestoreSync.getDeviceId:', e);
            return 'dev_' + Date.now();
        }
    },

    // قراءة users/{uid}/_syncMeta/{deviceId} → { lastSyncedAt: Timestamp } أو null
    async getSyncMeta() {
        const uid = this.getUid();
        if (!uid || !window.db) return null;
        try {
            const deviceId = this.getDeviceId();
            const ref = window.db.collection('users').doc(uid).collection('_syncMeta').doc(deviceId);
            const snap = await ref.get();
            if (!snap.exists) return null;
            return snap.data();
        } catch (e) {
            console.error('firestoreSync.getSyncMeta:', e);
            return null;
        }
    },

    // كتابة/تحديث users/{uid}/_syncMeta/{deviceId} بـ { lastSyncedAt: serverTimestamp }
    async updateSyncMeta() {
        const uid = this.getUid();
        if (!uid || !window.db) return false;
        try {
            const deviceId = this.getDeviceId();
            const ref = window.db.collection('users').doc(uid).collection('_syncMeta').doc(deviceId);
            await ref.set({
                lastSyncedAt: firebase.firestore.FieldValue.serverTimestamp()
            }, { merge: true });
            return true;
        } catch (e) {
            console.error('firestoreSync.updateSyncMeta:', e);
            return false;
        }
    }
};

if (typeof window !== 'undefined') window.firestoreSync = firestoreSync;
