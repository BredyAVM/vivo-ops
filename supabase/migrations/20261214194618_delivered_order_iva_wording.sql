-- Update operator messages and future audit descriptions only. Preserve existing records.
do $migration$
declare
  body text := pg_get_functiondef('app_private.delivered_order_invoice_v1(bigint,jsonb)'::regprocedure);
  old_label text;
  new_label text;
begin
  for old_label,new_label in select * from (values
    ('Solo Máster o Administración pueden solicitar la factura.', 'Solo Máster o Administración pueden agregar el IVA.'),
    ('Esta orden ya tiene factura o IVA. Actualiza el pedido.', 'Esta orden ya está marcada para facturación o tiene IVA. Actualiza el pedido.'),
    ('Vuelve a abrir la factura.', 'Vuelve a abrir «Agregar IVA».'),
    ('No se guardó la solicitud.', 'No se agregó el IVA.'),
    ('Factura solicitada después de la entrega', 'IVA agregado después de la entrega a petición del cliente'),
    ('Factura solicitada', 'IVA agregado')
  ) labels loop
    if strpos(body,old_label)=0 then raise exception 'Revisar mensaje de IVA: %',old_label; end if;
    body := replace(body,old_label,new_label);
  end loop;
  execute body;
end;
$migration$;
