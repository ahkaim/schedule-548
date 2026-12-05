// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: orange; icon-glyph: sf:wand.and.stars;

const CONFIG = {
  tokenKey: "schedule548_aupd_token",
  refreshTokenKey: "schedule548_refresh_token",
  tokenFingerprintKey: "schedule548_token_fingerprint",
  cacheUserKey: "schedule548_cache_person_id",
  cacheFilePrefix: "schedule548_cache_",
  cacheMaxAgeHours: 72,
  diaryURL: "https://school.mos.ru/diary/schedules/day",
  refreshMinutes: 15,
  timeZone: "Europe/Moscow",
  windowThresholdMinutes: 45,
  requestAttempts: 3
};

const C = {
  background: new Color("#F47700"),
  panel: new Color("#FF9A2E"),
  orange: new Color("#FFFFFF"),
  dark: new Color("#FFFFFF"),
  muted: new Color("#FFE1BD"),
  white: new Color("#FFFFFF"),
  red: new Color("#FFB0A0")
};

function moscowDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: CONFIG.timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(date);

  const values = {};
  for (const part of parts) {
    if (part.type !== "literal") values[part.type] = part.value;
  }

  return values.year + "-" + values.month + "-" + values.day;
}

function timeString(value) {
  const d = new Date(value);
  if (isNaN(d.getTime())) return "--:--";

  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: CONFIG.timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).format(d);
}

function dateLabel(dateString) {
  const d = new Date(dateString + "T12:00:00Z");

  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: CONFIG.timeZone,
    weekday: "short",
    day: "numeric",
    month: "short"
  }).format(d).toUpperCase();
}

function remainingText(targetDate, nowMs = Date.now()) {
  const targetMs = new Date(targetDate).getTime();

  if (!Number.isFinite(targetMs)) return "--";

  const totalMinutes = Math.max(0, Math.ceil((targetMs - nowMs) / 60000));
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;

  if (days > 0) return days + " д " + hours + " ч " + minutes + " мин";
  if (hours > 0) return hours + " ч " + minutes + " мин";
  return minutes + " мин";
}

function isMoscowWeekend(date = new Date()) {
  const weekday = new Intl.DateTimeFormat("en-US", {
    timeZone: CONFIG.timeZone,
    weekday: "short"
  }).format(date);

  return weekday === "Sat" || weekday === "Sun";
}

async function login() {
  const web = new WebView();
  await web.loadURL(CONFIG.diaryURL);

  const alert = new Alert();
  alert.title = "Авторизация МЭШ";
  alert.message =
    "В открывшемся окне войди в свой аккаунт МЭШ. " +
    "После загрузки дневника вернись в Scriptable.";
  alert.addAction("Продолжить");
  await alert.present();

  await web.present(true);

  // МЭШ хранит refresh-cookie как HttpOnly, поэтому получить его
  // через document.cookie нельзя. Запрашиваем новую пару токенов
  // из авторизованного WebView: браузер сам отправляет cookie.
  const result = await web.evaluateJavaScript(`
    (async function() {
      try {
        const response = await fetch("/v3/token/refresh", {
          method: "POST",
          credentials: "include",
          headers: {
            "Accept": "application/json",
            "Content-Type": "application/json"
          },
          body: "{}"
        });

        const data = await response.json();

        if (!response.ok ||
            !data.access_token ||
            !data.refresh_token) {
          completion(JSON.stringify({
            ok: false,
            status: response.status
          }));
        } else {
          completion(JSON.stringify({
            ok: true,
            accessToken: data.access_token,
            refreshToken: data.refresh_token
          }));
        }
      } catch (e) {
        completion(JSON.stringify({
          ok: false,
          error: String(e && e.message ? e.message : e)
        }));
      }
    })();
    0;
  `, true);

  let pair;
  try {
    pair = JSON.parse(result);
  } catch (e) {
    throw new Error("Не удалось получить токены МЭШ. Попробуй войти ещё раз.");
  }

  if (!pair || !pair.ok || !pair.accessToken || !pair.refreshToken) {
    throw new Error(
      "МЭШ не выдал пару токенов для обновления авторизации. " +
      "Попробуй снова открыть дневник и войти в аккаунт."
    );
  }

  // Refresh-токен одноразовый: сохраняем обе новые части пары сразу.
  Keychain.set(CONFIG.tokenKey, pair.accessToken);
  Keychain.set(CONFIG.refreshTokenKey, pair.refreshToken);

  return pair.accessToken;
}
async function getToken() {
  if (Keychain.contains(CONFIG.tokenKey)) {
    return Keychain.get(CONFIG.tokenKey);
  }

  if (config.runsInWidget) {
    throw new Error("Открой Scriptable и запусти скрипт для авторизации.");
  }

  return await login();
}

async function getTokenFingerprint(token) {
  const web = new WebView();

  await web.loadHTML(
    "<html><head></head><body></body></html>",
    "https://school.mos.ru/"
  );

  const result = await web.evaluateJavaScript(`
    (async function() {
      try {
        const data = new TextEncoder().encode(
          ${JSON.stringify(token)}
        );

        const digest = await crypto.subtle.digest(
          "SHA-256",
          data
        );

        const hex = Array.from(new Uint8Array(digest))
          .map(x => x.toString(16).padStart(2, "0"))
          .join("");

        completion(hex);
      } catch (e) {
        completion("ERROR:" + e.message);
      }
    })();
    0;
  `, true);

  if (!result || String(result).startsWith("ERROR:") ||
      String(result).length !== 64) {
    throw new Error("Не удалось вычислить отпечаток токена.");
  }

  return String(result);
}

async function waitSeconds(seconds) {
  await new Promise(resolve => {
    Timer.schedule(seconds, false, resolve);
  });
}

async function refreshAuthToken() {
  if (!Keychain.contains(CONFIG.refreshTokenKey)) {
    throw new Error("AUTH_EXPIRED");
  }

  const refreshToken = Keychain.get(CONFIG.refreshTokenKey);
  const req = new Request("https://school.mos.ru/v3/token/refresh");
  req.method = "POST";
  req.headers = {
    "Cookie": "aupd_refresh_token=" + refreshToken,
    "Origin": "https://school.mos.ru",
    "Referer": CONFIG.diaryURL,
    "Accept": "application/json",
    "Content-Type": "application/json"
  };
  req.body = "{}";

  const raw = await req.loadString();
  const status = req.response.statusCode;

  console.log("Обновление авторизации МЭШ: HTTP " + status);

  if (status === 401 || status === 403) {
    throw new Error("AUTH_EXPIRED");
  }

  if (status < 200 || status >= 300) {
    throw new Error("Не удалось обновить авторизацию МЭШ: HTTP " + status);
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    throw new Error("МЭШ вернул некорректный ответ при обновлении авторизации.");
  }

  if (!data.access_token || !data.refresh_token) {
    throw new Error("AUTH_EXPIRED");
  }

  // Важно: refresh-токен одноразовый. Сохраняем новую пару немедленно.
  Keychain.set(CONFIG.tokenKey, data.access_token);
  Keychain.set(CONFIG.refreshTokenKey, data.refresh_token);

  console.log("Пара токенов МЭШ успешно обновлена.");
  return data.access_token;
}

async function apiGet(path, token) {
  let lastError = null;
  let refreshAttempted = false;

  for (let attempt = 1; attempt <= CONFIG.requestAttempts; attempt++) {
    try {
      let activeToken = Keychain.contains(CONFIG.tokenKey)
        ? Keychain.get(CONFIG.tokenKey)
        : token;

      const makeRequest = async (authToken) => {
        const req = new Request("https://school.mos.ru" + path);
        req.method = "GET";
        req.headers = {
          "Authorization": "Bearer " + authToken,
          "Cookie": "aupd_token=" + authToken,
          "Accept": "application/json, text/plain, */*",
          "X-mes-subsystem": "familyweb",
          "X-Mes-Role": "student"
        };

        const raw = await req.loadString();
        return {
          raw,
          status: req.response.statusCode
        };
      };

      let response = await makeRequest(activeToken);

      console.log(
        "МЭШ HTTP: " + response.status + " (попытка " + attempt + ")"
      );
      console.log("МЭШ ответ: " +
        (response.raw.trim().startsWith("<") ? "HTML" : "не HTML"));

      if (response.status === 401 && !refreshAttempted) {
        refreshAttempted = true;
        activeToken = await refreshAuthToken();

        // Повторяем тот же API-запрос уже с новым access-токеном.
        response = await makeRequest(activeToken);

        console.log(
          "МЭШ HTTP после обновления авторизации: " + response.status
        );
      }

      if (response.status === 401) {
        throw new Error("AUTH_EXPIRED");
      }

      if (response.status >= 500 || response.status === 429) {
        throw new Error("Временная ошибка МЭШ: HTTP " + response.status);
      }

      if (response.status < 200 || response.status >= 300) {
        throw new Error("Ошибка МЭШ: HTTP " + response.status);
      }

      try {
        return JSON.parse(response.raw);
      } catch (e) {
        throw new Error(
          "МЭШ вернул ответ не в формате JSON. HTTP: " + response.status
        );
      }
    } catch (e) {
      lastError = e;
      if (String(e.message).includes("AUTH_EXPIRED")) throw e;

      console.log("Ошибка запроса, попытка " + attempt + ": " + e.message);
      if (attempt < CONFIG.requestAttempts) {
        await waitSeconds(attempt);
      }
    }
  }

  throw new Error(lastError
    ? "Не удалось получить ответ МЭШ после нескольких попыток: " + lastError.message
    : "Не удалось связаться с МЭШ.");
}
async function getSchedule(token) {
  const user = await apiGet("/v1/oauth/userinfo", token);

  if (!user.person_id) {
    throw new Error("Не найден идентификатор пользователя.");
  }

  const todayString = moscowDate(new Date());

  for (let offset = 0; offset <= 14; offset++) {
    const date = new Date(todayString + "T12:00:00Z");
    date.setUTCDate(date.getUTCDate() + offset);

    const dateString = date.toISOString().slice(0, 10);

    const query =
      "person_ids=" + encodeURIComponent(String(user.person_id)) +
      "&begin_date=" + encodeURIComponent(dateString) +
      "&end_date=" + encodeURIComponent(dateString);

    const data = await apiGet(
      "/api/eventcalendar/v1/api/events?" + query,
      token
    );

    if (!Array.isArray(data.response)) {
      throw new Error("Не удалось прочитать расписание.");
    }

    const lessons = data.response
      .filter(x =>
        x &&
        x.start_at &&
        x.finish_at &&
        !isNaN(new Date(x.start_at).getTime()) &&
        !isNaN(new Date(x.finish_at).getTime()) &&
        new Date(x.finish_at).getTime() >
          new Date(x.start_at).getTime()
      )
      .sort((a, b) =>
        new Date(a.start_at).getTime() -
        new Date(b.start_at).getTime()
      );

    const activeLessons = lessons.filter(x => !x.cancelled);

    if (activeLessons.length > 0) {
      lessons.scheduleDate = dateString;
      lessons.dayOffset = offset;
      lessons.isWeekendToday = isMoscowWeekend(new Date());
      lessons.personId = String(user.person_id);
      lessons.isCached = false;
      lessons.updatedAt = Date.now();
      return lessons;
    }
  }

  throw new Error("На ближайшие 14 дней занятий не найдено.");
}

function cachePath(personId) {
  const fm = FileManager.local();
  return fm.joinPath(
    fm.documentsDirectory(),
    CONFIG.cacheFilePrefix + String(personId) + ".json"
  );
}

function scheduleFingerprint(events) {
  const normalized = Array.from(events)
    .map(x => ({
      id: x.id || x.source_id || "",
      start_at: x.start_at || "",
      finish_at: x.finish_at || "",
      cancelled: Boolean(x.cancelled),
      subject_name: x.subject_name || "",
      room_number: x.room_number == null ? "" : String(x.room_number)
    }))
    .sort((a, b) => a.start_at.localeCompare(b.start_at));

  return JSON.stringify(normalized);
}

function readRawScheduleCache(personId) {
  if (!personId) return null;

  try {
    const fm = FileManager.local();
    const path = cachePath(personId);
    if (!fm.fileExists(path)) return null;

    const payload = JSON.parse(fm.readString(path));
    if (!payload || !Array.isArray(payload.lessons) ||
        String(payload.personId) !== String(personId) ||
        !payload.scheduleDate || !payload.savedAt) {
      return null;
    }
    return payload;
  } catch (e) {
    console.log("Не удалось прочитать предыдущую версию кэша: " + e.message);
    return null;
  }
}

function saveScheduleCache(events, previousPayload = null) {
  if (!events || !events.personId || !events.scheduleDate ||
      !Array.isArray(events) || events.length === 0) {
    throw new Error("Отмена сохранения: получено неполное расписание.");
  }

  const active = events.filter(x => !x.cancelled && x.start_at && x.finish_at);
  if (active.length === 0) {
    throw new Error("Отмена сохранения: нет корректных действующих уроков.");
  }

  const newFingerprint = scheduleFingerprint(events);
  const oldFingerprint = previousPayload && Array.isArray(previousPayload.lessons)
    ? scheduleFingerprint(previousPayload.lessons)
    : null;

  if (oldFingerprint === null) {
    console.log("Создаю первую сохранённую версию расписания.");
  } else if (oldFingerprint === newFingerprint &&
             previousPayload.scheduleDate === events.scheduleDate) {
    console.log("Изменений в расписании не обнаружено.");
  } else {
    console.log("Обнаружены изменения в расписании — обновляю кэш.");
  }

  const now = Date.now();
  const fm = FileManager.local();
  const payload = {
    savedAt: now,
    updatedAt: now,
    personId: String(events.personId),
    scheduleDate: events.scheduleDate,
    fingerprint: newFingerprint,
    lessons: Array.from(events)
  };

  const path = cachePath(events.personId);
  const tempPath = path + ".tmp";
  const backupPath = path + ".bak";
  fm.writeString(tempPath, JSON.stringify(payload));

  let movedOld = false;
  try {
    if (fm.fileExists(backupPath)) fm.remove(backupPath);
    if (fm.fileExists(path)) {
      fm.move(path, backupPath);
      movedOld = true;
    }
    fm.move(tempPath, path);
    if (fm.fileExists(backupPath)) fm.remove(backupPath);
  } catch (writeError) {
    if (fm.fileExists(tempPath)) fm.remove(tempPath);
    if (movedOld && fm.fileExists(backupPath) && !fm.fileExists(path)) {
      fm.move(backupPath, path);
    }
    throw writeError;
  }

  Keychain.set(CONFIG.cacheUserKey, String(events.personId));
  events.updatedAt = now;
  console.log("Кэш расписания успешно обновлён.");
}

function loadScheduleCache(personId) {
  if (!personId) return null;

  try {
    const fm = FileManager.local();
    const path = cachePath(personId);
    if (!fm.fileExists(path)) return null;

    const payload = JSON.parse(fm.readString(path));
    if (!payload || !Array.isArray(payload.lessons) ||
        String(payload.personId) !== String(personId) ||
        !payload.scheduleDate || !payload.savedAt) {
      return null;
    }

    const ageMs = Date.now() - Number(payload.savedAt);
    const maxAgeMs = CONFIG.cacheMaxAgeHours * 60 * 60 * 1000;
    if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > maxAgeMs) {
      console.log("Локальный кэш устарел и не будет использован.");
      return null;
    }

    const today = moscowDate(new Date());
    if (payload.scheduleDate < today) {
      console.log("Дата расписания в кэше уже прошла.");
      return null;
    }

    const todayUTC = new Date(today + "T00:00:00Z");
    const scheduleUTC = new Date(payload.scheduleDate + "T00:00:00Z");
    const dayOffset = Math.round(
      (scheduleUTC.getTime() - todayUTC.getTime()) / 86400000
    );

    if (dayOffset < 0 || dayOffset > 14) return null;

    const events = payload.lessons;
    events.scheduleDate = payload.scheduleDate;
    events.dayOffset = dayOffset;
    events.isWeekendToday = isMoscowWeekend(new Date());
    events.personId = String(personId);
    events.isCached = true;
    events.cachedAt = Number(payload.savedAt);
    events.updatedAt = Number(payload.updatedAt || payload.savedAt);
    return events;
  } catch (e) {
    console.log("Не удалось прочитать локальный кэш: " + e.message);
    return null;
  }
}

function updateTimeText(timestamp) {
  if (!timestamp || !Number.isFinite(Number(timestamp))) return "время неизвестно";
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: CONFIG.timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).format(new Date(Number(timestamp)));
}

function cacheAgeText(savedAt) {
  const minutes = Math.max(0, Math.floor((Date.now() - savedAt) / 60000));
  if (minutes < 1) return "только что";
  if (minutes < 60) return minutes + " мин назад";
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + " ч назад";
  return Math.floor(hours / 24) + " дн назад";
}

function getLessonState(events, nowMs = Date.now()) {
  const lessons = events
    .filter(x => !x.cancelled)
    .filter(x =>
      x.start_at &&
      x.finish_at &&
      !isNaN(new Date(x.start_at).getTime()) &&
      !isNaN(new Date(x.finish_at).getTime())
    )
    .sort((a, b) =>
      new Date(a.start_at).getTime() -
      new Date(b.start_at).getTime()
    );

  const current = lessons.find(x =>
    new Date(x.start_at).getTime() <= nowMs &&
    new Date(x.finish_at).getTime() > nowMs
  );

  const next = lessons.find(x =>
    new Date(x.start_at).getTime() > nowMs
  );

  if (current) {
    return {
      type: "lesson",
      current,
      next,
      previous: current,
      target: current.finish_at,
      now: nowMs
    };
  }

  if (next) {
    const previous = lessons
      .filter(x => new Date(x.finish_at).getTime() <= nowMs)
      .slice(-1)[0] || null;

    if (!previous) {
      return {
        type: "before",
        current: null,
        next,
        previous: null,
        target: next.start_at,
        now: nowMs
      };
    }

    const gapMs =
      new Date(next.start_at).getTime() -
      new Date(previous.finish_at).getTime();

    const thresholdMs =
      CONFIG.windowThresholdMinutes * 60 * 1000;

    return {
      type: gapMs >= thresholdMs ? "window" : "break",
      current: null,
      next,
      previous,
      gapMs,
      target: next.start_at,
      now: nowMs
    };
  }

  return {
    type: "finished",
    current: null,
    next: null,
    previous: lessons.length ? lessons[lessons.length - 1] : null,
    target: null,
    now: nowMs
  };
}

function roomText(lesson) {
  if (!lesson || lesson.room_number === null ||
      lesson.room_number === undefined ||
      String(lesson.room_number).trim() === "") {
    return "Каб. —";
  }

  return "Каб. " + String(lesson.room_number).trim();
}

function addText(parent, value, size, color, bold) {
  const t = parent.addText(String(value));
  t.font = bold
    ? Font.boldSystemFont(size)
    : Font.systemFont(size);
  t.textColor = color;
  return t;
}

function addCountdown(parent, targetDate, label) {
  if (label) {
    addText(parent, label, 9, C.muted, false);
    parent.addSpacer(3);
  }

  if (!targetDate) return;

  const value = remainingText(targetDate);
  addText(parent, value, 16, C.orange, true);
  addText(parent, "на момент обновления", 8, C.muted, false);
}

function makeWidget(events) {
  const widget = new ListWidget();

  const gradient = new LinearGradient();
  gradient.colors = [
    new Color("#FF8500"),
    new Color("#F36A00"),
    new Color("#E95B00")
  ];
  gradient.locations = [0, 0.55, 1];

  widget.backgroundGradient = gradient;
  widget.setPadding(18, 18, 18, 18);
  widget.refreshAfterDate =
    new Date(Date.now() + CONFIG.refreshMinutes * 60000);

  const state = events.dayOffset > 0
    ? null
    : getLessonState(events);

  const header = widget.addStack();
  header.layoutHorizontally();

  const heading = header.addText("РАСПИСАНИЕ • 548");
  heading.font = Font.boldSystemFont(10);
  heading.textColor = C.orange;

  header.addSpacer();

  const dateLabelText = events.dayOffset === 0
    ? "СЕГОДНЯ"
    : events.isWeekendToday
      ? "ВЫХОДНЫЕ"
      : events.dayOffset === 1
        ? "ЗАВТРА"
        : dateLabel(events.scheduleDate);

  const dateLabelView = header.addText(dateLabelText);
  dateLabelView.font = Font.boldSystemFont(9);
  dateLabelView.textColor = C.muted;

  widget.addSpacer(8);

  const main = widget.addStack();
  main.layoutHorizontally();
  main.spacing = 10;

  const left = main.addStack();
  left.layoutVertically();
  left.size = new Size(0, 0);

  if (events.dayOffset > 0) {
    addText(
      left,
      events.isWeekendToday
        ? "СЕЙЧАС ВЫХОДНЫЕ"
        : events.dayOffset === 1
          ? "ЗАВТРА"
          : "БЛИЖАЙШИЙ ДЕНЬ",
      9,
      C.muted,
      true
    );

    left.addSpacer(7);

    const first = events.find(x => !x.cancelled);

    if (first) {
      addText(
        left,
        events.isWeekendToday ? "БЛИЖАЙШИЙ УЧЕБНЫЙ ДЕНЬ" : "ПЕРВЫЙ УРОК",
        9,
        C.muted,
        true
      );
      left.addSpacer(5);
      addText(left, first.subject_name || "Урок", 17, C.dark, true);
      left.addSpacer(5);
      addText(
        left,
        timeString(first.start_at) + " – " + timeString(first.finish_at),
        11,
        C.orange,
        true
      );
      left.addSpacer(4);
      addText(left, roomText(first), 10, C.muted, false);
      left.addSpacer(8);
      addCountdown(left, first.start_at, "ДО НАЧАЛА ЗАНЯТИЙ");
    }

  } else if (state) {
    if (state.type === "lesson") {
      addText(left, "СЕЙЧАС ИДЁТ УРОК", 9, C.muted, true);
      left.addSpacer(5);
      addText(
        left,
        state.current.subject_name || "Урок",
        17,
        C.dark,
        true
      );
      left.addSpacer(5);
      addText(
        left,
        timeString(state.current.start_at) +
        " – " +
        timeString(state.current.finish_at),
        11,
        C.orange,
        true
      );
      left.addSpacer(4);
      addText(left, roomText(state.current), 10, C.muted, false);
      left.addSpacer(8);
      addCountdown(left, state.current.finish_at, "ДО КОНЦА УРОКА");

    } else if (state.type === "before") {
      addText(left, "ДО НАЧАЛА", 9, C.muted, true);
      left.addSpacer(6);
      addText(left, "Занятия ещё не начались", 14, C.dark, true);
      left.addSpacer(6);
      addText(left, "Первый урок в " + timeString(state.next.start_at), 10, C.muted, false);
      left.addSpacer(4);
      addText(left, roomText(state.next), 10, C.muted, false);
      left.addSpacer(8);
      addCountdown(left, state.next.start_at, "ДО ПЕРВОГО УРОКА");

    } else if (state.type === "break" || state.type === "window") {
      addText(
        left,
        state.type === "window" ? "ОКНО" : "ПЕРЕМЕНА",
        16,
        C.dark,
        true
      );
      left.addSpacer(6);
      addText(
        left,
        "Следующий урок в " + timeString(state.next.start_at),
        10,
        C.muted,
        false
      );
      left.addSpacer(4);
      addText(left, roomText(state.next), 10, C.muted, false);
      left.addSpacer(8);
      addCountdown(left, state.next.start_at, "ДО СЛЕДУЮЩЕГО УРОКА");

    } else {
      addText(left, "УЧЕБНЫЙ ДЕНЬ", 9, C.muted, true);
      left.addSpacer(5);
      addText(left, "ЗАВЕРШЁН", 17, C.dark, true);
      left.addSpacer(5);
      addText(left, "Хорошего дня!", 11, C.muted, false);
    }
  }

  main.addSpacer(8);

  const right = main.addStack();
  right.layoutVertically();
  right.cornerRadius = 12;
  right.setPadding(10, 10, 10, 10);

  const activeLessons = events
    .filter(x => !x.cancelled)
    .sort((a, b) =>
      new Date(a.start_at).getTime() -
      new Date(b.start_at).getTime()
    );

  let panelLesson;
  let remaining = [];

  if (events.dayOffset > 0) {
    panelLesson = activeLessons[1] || null;
    remaining = activeLessons.slice(2);
  } else if (state && state.type === "lesson") {
    panelLesson = state.next;
    remaining = panelLesson
      ? activeLessons.filter(x =>
          new Date(x.start_at).getTime() >
          new Date(panelLesson.start_at).getTime()
        )
      : [];
  } else if (state && state.type !== "finished" && state.next) {
    panelLesson = state.next;
    remaining = activeLessons.filter(x =>
      new Date(x.start_at).getTime() >
      new Date(panelLesson.start_at).getTime()
    );
  } else {
    panelLesson = null;
  }

  addText(right, "ДАЛЬШЕ ПО РАСПИСАНИЮ", 8, C.orange, true);
  right.addSpacer(8);

  if (panelLesson) {
    addText(right, timeString(panelLesson.start_at), 12, C.orange, true);
    right.addSpacer(3);
    addText(right, panelLesson.subject_name || "Урок", 12, C.dark, true);
    right.addSpacer(3);
    addText(right, roomText(panelLesson), 10, C.muted, false);

    if (remaining.length > 0) {
      right.addSpacer(9);
      addText(right, "ПОТОМ", 8, C.muted, true);

      for (const lesson of remaining.slice(0, 6)) {
        right.addSpacer(5);
        addText(
          right,
          timeString(lesson.start_at) + "  " +
          (lesson.subject_name || "Урок"),
          10,
          C.dark,
          false
        );
        addText(right, roomText(lesson), 8, C.muted, false);
      }
    } else {
      right.addSpacer(8);
      addText(right, "Других уроков нет", 9, C.muted, false);
    }
  } else if (events.dayOffset === 0 && state && state.type === "finished") {
    addText(right, "На сегодня занятий больше нет", 10, C.dark, true);
  } else {
    addText(right, "Других занятий нет", 11, C.dark, true);
  }

  widget.addSpacer();

  const footer = widget.addStack();

  const freshnessLabel = footer.addText(
    events.isCached
      ? "СОХРАНЕНО · обновлено " + updateTimeText(events.updatedAt)
      : "ОБНОВЛЕНО · " + updateTimeText(events.updatedAt || Date.now())
  );
  freshnessLabel.font = Font.boldSystemFont(8);
  freshnessLabel.textColor = C.muted;

  footer.addSpacer();

  const footerText = footer.addText("Расписание • 548");
  footerText.font = Font.boldSystemFont(9);
  footerText.textColor = C.muted;

  return widget;
}

async function showError(message) {
  const widget = new ListWidget();
  widget.backgroundColor = C.background;
  widget.setPadding(16, 16, 16, 16);

  addText(widget, "РАСПИСАНИЕ • 548", 11, C.orange, true);
  widget.addSpacer(10);
  addText(widget, "Не удалось загрузить расписание", 15, C.dark, true);
  widget.addSpacer(5);
  addText(widget, message, 11, C.muted, false);
  widget.addSpacer();
  addText(widget, "Открой Scriptable для повторной проверки", 9, C.muted, false);

  return widget;
}

let widget;
let cachedEvents = null;

try {
  let token = await getToken();
  let currentFingerprint = await getTokenFingerprint(token);

  const savedFingerprint = Keychain.contains(CONFIG.tokenFingerprintKey)
    ? Keychain.get(CONFIG.tokenFingerprintKey)
    : null;

  if (savedFingerprint && savedFingerprint === currentFingerprint) {
    const cachedPersonId = Keychain.contains(CONFIG.cacheUserKey)
      ? Keychain.get(CONFIG.cacheUserKey)
      : null;

    cachedEvents = loadScheduleCache(cachedPersonId);

    console.log(
      cachedEvents
        ? "Отпечаток совпадает. Кэш разрешён."
        : "Подходящего локального кэша нет."
    );
  } else {
    console.log("Отпечаток не совпадает. Старый кэш заблокирован.");
  }

  let events;

  try {
    events = await getSchedule(token);

  } catch (e) {
    if (String(e.message).includes("AUTH_EXPIRED")) {
      Keychain.remove(CONFIG.tokenKey);
      if (Keychain.contains(CONFIG.refreshTokenKey)) {
        Keychain.remove(CONFIG.refreshTokenKey);
      }
      if (Keychain.contains(CONFIG.tokenFingerprintKey)) {
        Keychain.remove(CONFIG.tokenFingerprintKey);
      }

      if (config.runsInWidget) {
        throw new Error(
          "Авторизация истекла. Запусти Scriptable для повторного входа."
        );
      }

      token = await login();

      currentFingerprint = await getTokenFingerprint(token);
      cachedEvents = null;
      events = await getSchedule(token);

    } else {
      throw e;
    }
  }

  // apiGet() мог обновить access-токен посреди загрузки расписания.
  // Поэтому отпечаток считаем заново именно для итогового токена.
  token = Keychain.get(CONFIG.tokenKey);
  currentFingerprint = await getTokenFingerprint(token);

  const previousPayload = readRawScheduleCache(events.personId);

  saveScheduleCache(events, previousPayload);

  Keychain.set(
    CONFIG.tokenFingerprintKey,
    currentFingerprint
  );

  widget = makeWidget(events);

} catch (e) {
  console.log(
    "Не удалось обновить расписание: " +
    String(e.message || e)
  );

  if (cachedEvents) {
    console.log("Показываю последнее сохранённое расписание.");
    widget = makeWidget(cachedEvents);
  } else {
    console.log("Безопасный кэш отсутствует. Показываю ошибку.");
    widget = await showError(String(e.message || e));
  }
}

if (config.runsInWidget) {
  Script.setWidget(widget);
} else {
  await widget.presentLarge();
}

Script.complete();
