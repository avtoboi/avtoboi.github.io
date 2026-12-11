// Мост Unity 2023 WebGL <-> SDK Яндекс Игр v2.
// Полное соответствие требованиям модерации Яндекс Игр:
// - window.unityInstance.SendMessage с очередью до инициализации Unity
// - LoadingAPI.ready() + GameplayAPI.start()/stop()
// - Автоопределение языка ysdk.environment.i18n.lang
// - Пауза игры и отключение звука во время рекламы и при скрытии вкладки
// - Строгая выдача награды ТОЛЬКО в onRewarded (при ошибке/незагрузке/раннем закрытии — отмена награды!)

var YaGame = {
    sdk: null,
    player: null,
    inited: false,
    sdkReady: false,
    readyWanted: false,
    adActive: false,
    lang: 'ru',
    pending: [],

    init: function () {
        if (this.inited) return;
        this.inited = true;

        var self = this;

        // Требование модерации: при сворачивании/переключении вкладки отключать звук и ставить игру на паузу
        document.addEventListener('visibilitychange', function () {
            if (document.hidden) {
                self.send('OnSystemPause', '1');
            } else if (!self.adActive) {
                self.send('OnSystemResume', '1');
            }
        });

        if (typeof YaGames === 'undefined') {
            console.warn('[Yandex] SDK /sdk.js не найден на странице');
            return;
        }

        YaGames.init().then(function (sdk) {
            self.sdk = sdk;
            self.sdkReady = true;
            console.log('[Yandex] SDK v2 инициализирован');

            // Автоопределение языка пользователя из Яндекс Игр
            try {
                self.lang = (sdk.environment.i18n.lang || 'ru').toLowerCase();
            } catch (e) {
                self.lang = 'ru';
            }
            try { document.documentElement.lang = self.lang; } catch (e) { }
            self.send('SetLanguage', self.lang);

            if (self.readyWanted) self.ready();

            // Облачные сохранения игрока
            sdk.getPlayer({ scopes: false }).then(function (player) {
                self.player = player;
                return player.getData();
            }).then(function (data) {
                if (data) {
                    if (typeof data.profile === 'string' && data.profile.length > 2) {
                        try { localStorage.setItem('autobattle_profile_v2', data.profile); } catch (e) { }
                        self.send('OnCloudProfile', data.profile);
                    } else if (typeof data.bots === 'number') {
                        self.save(data.bots, data.solo ? 1 : 0);
                        self.send('OnCloudSave', JSON.stringify({ bots: data.bots, solo: data.solo ? 1 : 0 }));
                    }
                }
            }).catch(function (e) { console.warn('[Yandex] player:', e); });

            try {
                sdk.on('game_api_pause', function () { self.send('OnSystemPause', '1'); });
                sdk.on('game_api_resume', function () { if (!self.adActive) self.send('OnSystemResume', '1'); });
            } catch (e) { }
        }).catch(function (e) {
            console.warn('[Yandex] init error:', e);
        });
    },

    onUnityReady: function () {
        if (!window.unityInstance) return;
        for (var i = 0; i < this.pending.length; i++) {
            var m = this.pending[i];
            try { window.unityInstance.SendMessage(m.obj, m.method, m.val); } catch (e) { }
        }
        this.pending = [];
    },

    sendTo: function (obj, method, value) {
        var val = value === undefined ? '' : String(value);
        if (window.unityInstance && typeof window.unityInstance.SendMessage === 'function') {
            try { window.unityInstance.SendMessage(obj, method, val); }
            catch (e) { console.warn('[Yandex] SendMessage:', obj, method, e); }
        } else {
            this.pending.push({ obj: obj, method: method, val: val });
        }
    },

    send: function (method, value) {
        this.sendTo('GameManager', method, value);
    },

    ready: function () {
        if (!this.sdkReady || !this.sdk) {
            this.readyWanted = true;
            return;
        }
        try {
            if (this.sdk.features && this.sdk.features.LoadingAPI) {
                this.sdk.features.LoadingAPI.ready();
                console.log('[Yandex] LoadingAPI.ready()');
            }
        } catch (e) { console.warn('[Yandex] ready:', e); }
    },

    gameplay: function (start) {
        if (!this.sdkReady || !this.sdk || !this.sdk.features || !this.sdk.features.GameplayAPI) return;
        try {
            if (start) this.sdk.features.GameplayAPI.start();
            else this.sdk.features.GameplayAPI.stop();
        } catch (e) { console.warn('[Yandex] gameplay:', e); }
    },

    adStart: function () {
        if (this.adActive) return;
        this.adActive = true;
        this.send('OnAdStart', '1');
    },

    adEnd: function () {
        if (!this.adActive) return;
        this.adActive = false;
        this.send('OnAdEnd', '1');
    },

    interstitial: function () {
        var self = this;
        if (!this.sdkReady || !this.sdk || !this.sdk.adv) return;

        try {
            this.sdk.adv.showFullscreenAdv({
                callbacks: {
                    onOpen: function () {
                        self.adStart();
                    },
                    onClose: function (wasShown) {
                        console.log('[Yandex] interstitial closed, wasShown=', wasShown);
                        self.adEnd();
                    },
                    onError: function (e) {
                        console.warn('[Yandex] interstitial error', e);
                        self.adEnd();
                    }
                }
            });
        } catch (e) {
            console.warn('[Yandex] interstitial exception', e);
            self.adEnd();
        }
    },

    rewarded: function (objectName, methodName) {
        var self = this;
        // Если SDK не загружен или реклама недоступна — НИКОГДА не выдаём награду!
        if (!this.sdkReady || !this.sdk || !this.sdk.adv) {
            console.warn('[Yandex] rewarded unavailable (SDK not ready)');
            this.sendTo(objectName, 'OnRewardFailed', '1');
            return;
        }

        var rewardedOk = false;
        try {
            this.sdk.adv.showRewardedVideo({
                callbacks: {
                    onOpen: function () {
                        self.adStart();
                    },
                    onRewarded: function () {
                        rewardedOk = true;
                        self.sendTo(objectName, methodName, '1');
                    },
                    onClose: function () {
                        self.adEnd();
                        if (!rewardedOk) {
                            self.sendTo(objectName, 'OnRewardClosed', '0');
                        }
                    },
                    onError: function (e) {
                        console.warn('[Yandex] rewarded error', e);
                        self.adEnd();
                        if (!rewardedOk) {
                            self.sendTo(objectName, 'OnRewardFailed', '1');
                        }
                    }
                }
            });
        } catch (e) {
            console.warn('[Yandex] rewarded exception', e);
            self.adEnd();
            this.sendTo(objectName, 'OnRewardFailed', '1');
        }
    },

    save: function (bots, solo) {
        var data = { bots: bots, solo: solo ? 1 : 0 };
        try { localStorage.setItem('autobattle_save', JSON.stringify(data)); } catch (e) { }
        if (this.player) {
            try { this.player.setData({ bots: bots, solo: !!solo }).catch(function () { }); } catch (e) { }
        }
    },

    load: function (key) {
        try {
            var raw = localStorage.getItem('autobattle_save');
            if (!raw) return -1;
            var d = JSON.parse(raw);
            if (key === 'bots') return typeof d.bots === 'number' ? d.bots : -1;
            if (key === 'solo') return d.solo ? 1 : 0;
        } catch (e) { }
        return -1;
    },

    saveJson: function (json, bots, solo) {
        try { localStorage.setItem('autobattle_profile_v2', json); } catch (e) { }
        try { localStorage.setItem('autobattle_save', JSON.stringify({ bots: bots, solo: !!solo })); } catch (e) { }
        if (this.player) {
            try { this.player.setData({ profile: json, bots: bots, solo: !!solo }).catch(function () { }); } catch (e) { }
        }
    },

    loadJson: function () {
        try { return localStorage.getItem('autobattle_profile_v2') || ''; } catch (e) { return ''; }
    },

    submitScore: function (board, score) {
        if (!this.sdkReady || !this.sdk) return;
        try {
            this.sdk.getLeaderboards().then(function (lb) {
                lb.setLeaderboardScore(board, score);
            }).catch(function () { });
        } catch (e) { }
    }
};

// ---------------------------------------------------------------- экспорт для Unity jslib

function YaInit() { YaGame.init(); }
function YaGameReady() { YaGame.ready(); }
function YaGameplay(start) { YaGame.gameplay(start === 0 ? false : true); }
function YaInterstitial() { YaGame.interstitial(); }
function YaRewarded(obj, method) { YaGame.rewarded(obj, method); }
function YaSave(bots, solo) { YaGame.save(bots, solo); }
function YaLoadBots() { return YaGame.load('bots'); }
function YaLoadSolo() { return YaGame.load('solo'); }
function YaSaveJson(json, bots, solo) { YaGame.saveJson(json, bots, solo); }
function YaLoadJson() { return YaGame.loadJson(); }
function YaSubmitScore(board, score) { YaGame.submitScore(board, score); }
