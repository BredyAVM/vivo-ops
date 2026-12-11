# Origen y responsable de reconteos

## Regla de presentación

- Distinguir «Solicitado automáticamente por el sistema» de «Solicitado por: [nombre]».
- Mostrar el motivo automático (diferencia en bebidas), separado de «Reconteo realizado por: [nombre]».
- Antes de presentar: «Reconteo pendiente de realizar». Sin identidad disponible: «No identificado en el registro», nunca inventar un responsable.
- Aplica al historial general, detalle y reconteos hijos, tarjetas de Máster, pendientes/selección/historial de Cocina. El detalle conserva además el autor por ítem.
- No cambia las cantidades, la referencia original, la aprobación ni el carácter ciego de la captura.

## Fuentes existentes y compatibilidad

`inventory_counts.requested_by_user_id` identifica al solicitante humano; `submitted_by_user_id` al usuario que presentó la captura. El motor de captura registra también `inventory_count_lines.counted_by_user_id` por ítem.

En los reconteos automáticos, `requested_by_user_id` contiene al operador que disparó el proceso al presentar el conteo inicial: **no significa una solicitud manual**. El origen se reconoce por la marca que ya escriben las funciones automáticas en `notes`, incluyendo la versión histórica anterior a la limitación a bebidas.

La migración `20261211191802_inventory_recount_actor_names_v1.sql` conserva esa primera línea al sustituir las notas durante el envío y no duplica la marca al añadir observaciones. Las observaciones humanas se muestran por separado. No agrega tablas ni columnas ni modifica registros históricos. Un registro antiguo cuya marca ya se hubiera borrado no puede reconstruirse con certeza solo a partir del nombre del solicitante.

## Permisos

Máster y Administración leen los nombres mediante las relaciones existentes. Cocina usa una lectura acotada `inventory_recount_actor_names_v1(bigint[])`: requiere sesión activa y rol autorizado, devuelve solamente los dos nombres y el ID de los reconteos solicitados. Cocina solo puede consultar reconteos a cargo de Cocina. No expone perfiles completos, saldos ni conteos ajenos a su ámbito. Asesor, anónimo y service_role no tienen acceso a esta función. No se amplía la política de perfiles.

La consulta requiere `SECURITY DEFINER` precisamente porque Cocina no puede leer otros perfiles. El aviso [0029 del auditor de Supabase](https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable) se revisó: el acceso autenticado es intencional, con validación interna de sesión, usuario activo, rol, ámbito y máximo de IDs. No se concede a `PUBLIC` ni `anon`. La función no escribe datos y fija un `search_path` vacío.

## Caso auditado (horario Caracas)

- INV-0591: 11/12/2026, 14:27, Pepsi 2 Lts reportada con 25 UND frente a 13 esperadas, sin ajuste aprobado.
- INV-0592: origen automático; realizado por Anyeli Chourio a las 14:29, 13 UND.
- INV-0593: solicitado por Jacqueline Aular; realizado por Anyeli Chourio a las 14:32, 13 UND.

## Verificación

Pruebas de renderizado, clasificación automática/manual/histórica, nombres ausentes, captura pendiente, conservación de notas y permisos de lectura en PostgreSQL local. Regresión del motor de aprobación con la nueva protección de notas: el reconteo continúa sin cambiar stock hasta que se aprueba y conserva la referencia original.

Resultado: 114 pruebas de inventario aprobadas; compilación de producción y lint de los archivos modificados correctos. Migración aplicada y lectura autenticada de INV-0592/0593 verificada en producción. Los cambios no registran movimientos ni aprueban conteos.
