-- Retensi 30 hari untuk bot_errors.
-- Jalankan manual/periodik (mis. bulanan), bukan otomatis di phase 1.
-- Perhatian: perintah ini menghapus data permanen.

with deleted as (
  delete from public.bot_errors
  where created_at < now() - interval '30 days'
  returning id
)
select count(*) as deleted_rows from deleted;