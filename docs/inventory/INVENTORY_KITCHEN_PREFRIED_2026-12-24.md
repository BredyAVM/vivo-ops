# Uso de prefritos en Cocina

- Antes de tomar la orden, Máster ve una estimación. Al pasar de confirmada a preparación se reserva la mezcla por producto, sin descontar. Un ingreso posterior no la cambia. Si la reserva falla, la orden sigue y se mantiene el cálculo automático.
- En Preparando → Prefritos · revisar uso → Ajustar, indicar el total de UND prefritas usadas para ese producto, no el incremento ni los servicios. Se permite cero. Guardar reemplaza el reparto, no registra pérdidas. Solo cuentan las UND destinadas a freír, incluidas las de combos.
- Si faltaron crudas, marcar la casilla para avisar a Máster. Si lo realmente utilizado supera el saldo libre de prefritos, se avisa incluso sin marcarla. Las averías o mermas identificadas se registran una sola vez en Inventario → Pérdidas. Si se desconoce la causa, revisar con un conteo, no inventar una baja.
- Al marcar lista se registra una única salida de cada origen. Ejemplo: para 50 UND con 20 prefritas de un servicio de 25, se descuentan 30 crudas y 0,8 servicios. Si antes figuraban 50 crudas, las otras 20 quedan como saldo teórico hasta conciliar. No se vuelven a descontar al entregar.
- Las ventas directas de servicios prefritos y bebidas mantienen su momento de salida habitual. Una venta de crudo al mayor no puede sustituirse.

El reparto vigente vive en los compromisos de la orden, en capture_details.kitchen_split. El movimiento es la evidencia del consumo. Si se modifica el pedido y se reconstruyen sus compromisos, volver a revisar el reparto antes de marcar lista.
