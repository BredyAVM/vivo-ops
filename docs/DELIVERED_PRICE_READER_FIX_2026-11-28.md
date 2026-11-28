# Ajustar precios después de la entrega · 28 de noviembre de 2026

La orden 43-10 necesitaba cambiar únicamente el cobro de Delivery Zona 2 de USD 4,00 a USD 0,00. «Ajustar precios» permitió preparar el cambio, pero el guardado falló con `permission denied for table delivery_settlements`. El intento se revirtió completo.

La función de guardado, que ejecuta con los permisos del administrador, consultaba directamente `get_order_financial_state` para obtener la fecha de referencia de entrega. Ese cálculo depende de liquidaciones privadas, cuya lectura directa está restringida. El editor ya obtenía la misma información mediante `get_orders_financial_state`, que comprueba autorización por orden.

La migración `20261128232241_delivered_price_authorized_financial_reader_v1.sql` cambia exclusivamente esa consulta para reutilizar el lector autorizado con una lista de una orden. Conserva función, firma, validaciones, permisos, bloqueo de órdenes y períodos e idempotencia. No añade funciones privilegiadas ni concede lectura de las tablas privadas.

Comprobación: 25 pruebas de ajustes posteriores a la entrega, incluyendo reproducción del error y reversión, permiso administrativo, delivery cero con lectura directa denegada, períodos cerrados, comisiones pagadas, reintentos, precios y cantidades. También pasaron 100 pruebas de comisiones. Los avisos de seguridad de Supabase son idénticos antes y después.

Después se guardó la modificación desde la pantalla de Administración, en la sesión de Bredy Velásquez. Auditoría 1074: solo la línea 17791 cambia a cero. La orden continúa entregada, con el resto de productos y tasa 928,55; total y pendiente USD 111,00, equivalente Bs 103.069,05. El cierre preliminar 854 se actualizó mediante el proceso existente de la aplicación. La pantalla se recargó y confirmó los importes persistidos.
