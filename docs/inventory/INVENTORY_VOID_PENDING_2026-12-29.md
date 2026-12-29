# Anular sin aplicar · 29 dic 2026

Máster o Administración → Inventario → Conteos y revisiones → abrir el folio enviado → escribir motivo → Anular sin aplicar → confirmar. Para un conteo abierto sin captura se conserva la acción anterior. No usar la anulación para corregir movimientos ya aplicados, aperturas o un padre que aún tiene un hijo activo.

La RPC inventory_void_pending_count_v1 valida rol activo, bloquea los ítems y la cabecera en el orden de revisión, comprueba el estado y rechaza si ya se aprobó. Repetir la misma anulación devuelve replayed. El historial conserva líneas, usuario, hora y motivo. Solo se resuelven alertas de conteo de los folios cerrados.

- Hijo enviado sin movimientos: cancelled; sus líneas quedan sin aplicar (superseded).
- Ancestros: solo se recorre la rama vinculada. Si una línea tenía movimiento por aprobación anterior, conserva ese movimiento. Si no, se descarta su cifra pendiente. Las líneas ajenas no se alteran. Sin otras revisiones pendientes el padre queda cerrado con las aprobaciones previas o cancelado si no tiene ninguna. El padre enviado de una comprobación automática permanece para decisión independiente.
- Para volver a comprobar una cifra descartada, solicitar un conteo nuevo del ítem desde Máster. No editar un folio histórico.

Verificación operativa autorizada (no incluida como datos en la migración): INV-0599 anulado, INV-0596 conservó 21 movimientos incluida su referencia de empanadas. INV-0609 e intermedio INV-0608 anulados, INV-0607 conservó 16 movimientos y 6 líneas sin aplicar. Cero movimientos de los hijos, mismos identificadores e importes de los 37 del origen, mismos saldos y 7 alertas cerradas. Sin bloqueos pendientes para los 7 ítems.
