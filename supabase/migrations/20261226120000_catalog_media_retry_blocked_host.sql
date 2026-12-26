-- Remet en file d'attente les photos refusées à tort avec « blocked-image-host ».
--
-- Wikimedia sert désormais ses miniatures depuis thumb.wikimedia.org, que la
-- fonction cache-catalog-media refusait. Les fiches touchées étaient marquées
-- comme tentées et n'auraient été reprises qu'au bout de 30 jours. Seules les
-- clés de tentative sont retirées ; image_url et les autres tags restent intacts.
-- Idempotente (ne touche plus rien une fois les fiches reprises).

update public.external_catalog_items
set tags = tags - 'catalog_image_attempted_at' - 'catalog_image_status' - 'catalog_image_error'
where tags ->> 'catalog_image_error' = 'blocked-image-host';
