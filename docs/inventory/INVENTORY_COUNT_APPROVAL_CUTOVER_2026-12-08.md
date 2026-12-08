# Conteos sujetos a aprobación por ítem

Decisión expresa del usuario, 2026-12-08. Sustituye el ajuste inmediato al
presentar establecido en bloques anteriores.

## Operación

- Cocina registra un conteo ciego: no cambia el saldo ni su referencia vigente.
- Máster/Administración acepta todo o selecciona ítems para reconteo y acepta
  los restantes. El botón lo indica expresamente.
- Solo los ítems aceptados generan el ajuste. Los pendientes conservan el saldo
  anterior, que sigue recibiendo consumos, entradas, averías y demás movimientos.
- Un reconteo muestra referencia original, primer conteo, reconteo y diferencia
  original. Si hubo movimientos intermedios se muestra también el esperado al
  contar y la diferencia considerando esos movimientos.
- Aprobar una diferencia también es válido: el conteo aceptado pasa a ser la
  nueva base. Ejemplo: sistema 400, contado 200, venta posterior 20; aprobar
  deja 180, no 200. Recontar 200 antes de aprobar no oculta la diferencia de -200.
- Aprobar un hijo cierra la revisión del padre sin volver a aplicar su primer
  número. Las otras líneas ya aprobadas no se recalculan.
- Un reconteo complementario de un ítem previamente aceptado no revoca aquella
  aprobación; conserva ese saldo hasta la nueva decisión.
- Un conteo más antiguo no sobrescribe otro más reciente aprobado: la línea
  antigua queda `superseded`, identificada en pantalla.
- Se mantiene el corte de crudos en Preparado y el de bebidas al salir. No se
  añaden bloqueos a órdenes. Los ajustes administrativos explícitos, entradas y
  pérdidas mantienen su circuito anterior; no son conteos pendientes.

## Auditoría y diseño

Se reutilizan tablas, referencias padre/hijo, cantidades esperadas/contadas,
estados y movimientos existentes. Se añaden solamente:

1. `inventory_counts.submission_operation_id`: idempotencia del envío sin
   fabricar movimientos de stock. `request_operation_id` ya identifica otra
   operación y no se sobrescribe.
2. `inventory_count_lines.stock_movement_anchor_id`: último movimiento del ítem
   visible bajo bloqueo al capturar. Permite conservar movimientos posteriores
   aunque una transacción haya comenzado antes de la captura. Cero significa
   que no existían movimientos; es un corte, no una clave foránea.

La captura y aprobación bloquean ítems en orden estable. La aprobación calcula
`contado + movimientos físicos posteriores - saldo actual`, registra un
`stock_count` por línea y guarda su `movement_id`. No suma correcciones de otros
conteos ni sus reversos como si fueran entradas físicas. Los movimientos no se
borran. Se conservan permisos; solo Máster/Admin puede aceptar. La lectura del
contexto es invocadora y respeta las políticas existentes.

Los tres caminos de presentación (general, reconteo de borrador y apertura
incremental) quedan sujetos a aprobación. La apertura solo inicializa stock al
aprobar, incluso si requiere un reconteo. Envíos y aprobaciones repetidos no
duplican registros ni ajustes.

## Corrección de pendientes existentes

La auditoría detectó siete ítems sin aceptar en INV-0561 y su reconteo INV-0562;
28 líneas del padre sí estaban aceptadas. El script separado
`supabase/repairs/20261208_pending_count_approval_cutover.sql` valida que esos
estados sigan vigentes y que no haya conteos posteriores. Revierte con nuevos
movimientos los 14 efectos provisionales, conserva originales, cifras contadas,
autores y notas, restaura la referencia y deja las líneas pendientes. No acepta
conteos por el usuario ni modifica las 28 líneas aceptadas. Si la revisión
avanzó, aborta y exige volver a auditar. No se ejecuta como parte de la migración
de estructura ni contra otros registros históricos.

Ejecutado y verificado: 14 reversos trazables, siete líneas del reconteo todavía
`submitted` sin ajuste aplicado y las 28 líneas aceptadas conservadas. En INV-0562
Bombys vuelve a comparar 86 UND contra 56 UND (diferencia -30), no 56 contra 56.

## Pruebas

Pruebas PostgreSQL con PGlite y funciones auditadas: referencia 400/200/200;
ventas, ingresos y pérdidas entre captura y aprobación; aprobación parcial;
reconteos múltiples y complementarios; repeticiones y claves reutilizadas;
aprobaciones fuera de orden; verificación automática de bebidas; aperturas y
borradores; permisos; reparación de pendientes con movimientos intermedios.
Pruebas de renderizado de la vista real verifican cifras, etiquetas, diferencias
y captura ciega. Suite de inventario y regresión de catálogo, más compilación
de producción. La comprobación global adicional `tsc --noEmit` incluye errores
preexistentes de otras pruebas; el build usa la configuración de producción.

Resultado: 44 pruebas de inventario y 203 de catálogo aprobadas; build correcto.
Además se verificó la aprobación de INV-0562 en producción dentro de una
transacción finalizada en `ROLLBACK`: saldos con movimientos posteriores,
resolución del padre y segundo intento sin movimientos adicionales. Los conteos
reales quedaron pendientes. No aparecieron nuevas advertencias de seguridad,
rendimiento o salud respecto de la auditoría previa.

Migración: `20261208195801_inventory_count_approval_cutover_v1.sql`.
