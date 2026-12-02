# Nómina: saldo canónico y mensajes de confirmación

## Problema

La acción de nómina consultaba directamente `get_order_financial_state`, que
ejecuta con los permisos del usuario. El cálculo incorpora liquidaciones de
delivery cuyas tablas no se leen directamente desde la sesión autenticada.
Ante el error de permisos, la acción reconstruía el saldo desde movimientos
bancarios. Esa suma omite los fondos del cliente y podía declarar pagada una
orden cuyo recibo anterior ya se había trasladado al fondo.

El error lanzado cruzaba la frontera de Server Actions como una excepción y
producción mostraba React #441 en lugar de una explicación de la operación.

## Corrección

- La lectura compartida usa `get_orders_financial_state` con un único ID. Esa
  función ya valida el acceso por orden antes de leer el libro completo.
- Un error de consulta detiene la operación; nómina tampoco reconstruye el
  saldo desde movimientos cuando falta un resultado válido.
- La confirmación devuelve su comprobante. Nómina reutiliza su grupo para la
  compensación interna, sin intentar modificar movimientos ya confirmados.
- El formulario recibe los rechazos esperados como datos y muestra mensajes
  claros. Conserva la revisión previa, el bloqueo de doble clic y la fecha
  elegida. Las descripciones usan el número corto de orden.

No se amplían permisos, no hay migración y no se modifican pagos históricos,
fondos, precios, inventario ni reglas de comisión. La cuenta de personal
conserva el ingreso del pago y su salida espejo; no se mueven bancos ni caja.

## Verificación

`npm run test:staff-payroll` cubre saldo tras traslado a fondo, nómina completa
y parcial, cuenta VES, rechazo de saldo ausente o inválido, saldo reducido,
orden ya pagada, permisos administrativos y respuestas sin errores técnicos.

Ensayo en base de datos con rol `authenticated` y usuario administrador:
confirmación en cuenta de personal y compensación vinculada, saldo final cero,
grupo interno neto cero. Se compararon precios, artículos, fondos, recibo
original y orden de reemplazo. Toda la transacción terminó con `ROLLBACK`.

Los detalles de la orden real y los resultados del ensayo se conservan fuera
del repositorio público en el archivo privado de auditoría.
