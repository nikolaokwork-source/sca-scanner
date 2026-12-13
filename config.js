/*
 * SCA Door Scanner — налаштування API Numotamo.
 *
 * ВАЖЛИВО: публічної документації api.numotamo.com/v3 немає, тому адреси
 * запитів нижче — ЗАГЛУШКИ. Коли Numotamo дасть документацію (або приклад
 * запиту з Numo Scanner), треба змінити лише цей файл:
 *   1) endpoints.check  — запит перевірки квитка (обов'язково);
 *   2) endpoints.events — список подій (необов'язково);
 *   3) mapCheck / mapEvents — як читати їхню відповідь.
 * Решта додатка не зміниться.
 */
window.SCANNER_CONFIG = {
  apiBase: 'https://api.numotamo.com/v3/',

  // Як передавати ключ доступу. Сам ключ вводиться в додатку (Налаштування),
  // зберігається лише на цьому пристрої і в коді не записаний.
  auth: { header: 'Authorization', prefix: 'Bearer ' },

  endpoints: {
    // TODO: уточнити в Numotamo. null = вибір події пропускається.
    events: null, // приклад: { method: 'GET', path: 'events' }

    // TODO: уточнити в Numotamo. {code} і {event} підставляються автоматично.
    check: {
      method: 'POST',
      path: 'tickets/scan',
      body: ({ code, event }) => ({ code, event_id: event || undefined }),
    },
  },

  /*
   * Перетворює відповідь API на один із станів:
   *   ok      — пропустити
   *   used    — квиток уже сканували
   *   invalid — квиток не знайдено / не для цієї події / скасовано
   * Поки формат невідомий, функція пробує типові назви полів.
   */
  mapCheck(httpStatus, json) {
    const j = json || {};
    const d = j.data || j.ticket || j.result || j;
    const s = String(d.status || j.status || '').toLowerCase();
    const info = {
      holder: d.holder || d.name || d.customer_name || d.full_name || '',
      type: d.ticket_type || d.type || d.category || d.zone || '',
      seat: d.seat || d.place || '',
      event: d.event_name || (d.event && d.event.name) || '',
      usedAt: d.used_at || d.scanned_at || d.checked_in_at || '',
      message: (j.error && j.error.message) || j.message || (typeof j.error === 'string' ? j.error : '') || d.message || '',
    };
    if (httpStatus === 409 || /used|scanned|already|checked/.test(s) || d.already_used || d.is_used) {
      return { state: 'used', ...info };
    }
    if (httpStatus >= 200 && httpStatus < 300 && (d.valid !== false) && !/error|fail|invalid|cancel|refund|not.?found/.test(s)) {
      return { state: 'ok', ...info };
    }
    return { state: 'invalid', ...info };
  },

  mapEvents(json) {
    const list = Array.isArray(json) ? json : (json.data || json.events || json.items || []);
    return list.map(e => ({ id: e.id, name: e.name || e.title, date: e.date || e.start_date || e.starts_at || '' }));
  },
};
