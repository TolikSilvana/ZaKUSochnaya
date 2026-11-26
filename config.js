/* Таверна статика: куда подключаться.
   Оба значения берутся в Supabase → Project Settings → API (или кнопка «Connect» вверху проекта):
   - Project URL                    → supabaseUrl
   - anon public / Publishable key  → supabaseAnonKey
   Эти два значения не секретные: их видит любой посетитель сайта. Защищают данные правила из setup/1-setup.sql.
   НИКОГДА не вставляй сюда service_role / Secret key. */
window.TAVERN_CONFIG = {
  supabaseUrl: 'https://ufteueyvobhhemuiwjlk.supabase.co',
  supabaseAnonKey: 'sb_publishable_aTk96gRJwh_4OeLjFtmBiA_d1Edmq4N'
};
