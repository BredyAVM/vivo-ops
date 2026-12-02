# Menú comercial de Muérdeme

El menú aprobado quedó cargado el 2 de diciembre de 2026. Después de las pruebas del [bloque 16](MUERDEME_BLOCK_16_OPENING_2026-12-02.md), sus ventas quedaron habilitadas para asesor, counter, máster y administración. Muérdeme comienza sin descuento de inventario. Reutiliza el catálogo configurable y sus revisiones existentes; no agrega tablas ni columnas. Los bloques 13 a 16 están completados.

## Precios y composición

| Hamburguesa | Simple 100 g | Doble 2 × 100 g |
| --- | ---: | ---: |
| Muérdeme | USD 5,99 | USD 7,99 |
| Cheeseburger | USD 5,49 | USD 7,49 |
| Oklahoma | USD 5,49 | USD 7,49 |
| Big Tasty | USD 5,49 | USD 7,49 |
| Pork Style | USD 6,99 | USD 8,99 |

Todas incluyen pan de papa, carne de res y una lonja de queso americano por carne. Pork Style conserva esa base y añade lomo de cerdo deshilachado; no sustituye la carne de res.

- Muérdeme: tocineta, pepinillos, cebolla picadita y salsa American Tasty.
- Cheeseburger: pepinillos, cebolla picadita y salsa American Tasty.
- Oklahoma: cebolla dorada con la carne a la plancha y salsa American Tasty.
- Big Tasty: lechuga, pepinillos, cebolla picadita y salsa American Tasty.
- Pork Style: lomo de cerdo deshilachado, cebolla crujiente y salsa de tocineta ahumada Pig Warrior.

Papas de 120 g: USD 1 al añadirlas a una hamburguesa; USD 2 como producto separado. Extra de tocineta y extra de queso americano: USD 1 cada uno. No se inventaron pesos de los extras ni de las salsas.

## Operación

Administración revisa los productos en **Negocio → Marcas y Muérdeme → Catálogo de Muérdeme**. Las presentaciones con papas son variantes de la misma hamburguesa, no productos independientes ni una porción adicional cobrada dos veces.

En el configurador compartido se elige simple o doble, se desmarcan ingredientes para retirarlos y se seleccionan extras. Las papas empiezan desmarcadas. Cambiar simple/doble o añadir/quitar papas conserva los retiros y extras compatibles. Dos hamburguesas con cambios distintos se mantienen separadas. Retirar un ingrediente no rebaja el precio.

Como configuración inicial, cada tipo de extra permite cero o una porción por hamburguesa; Administración puede ajustar ese máximo en el catálogo. El pan y la carne son la base fija; el queso y los acompañamientos pueden retirarse. No se crearon combos, bebidas ni nuevas condiciones de comisión.

## Datos y verificación

### Campaña de degustación

Los asesores disponen de cinco obsequios de campaña: hamburguesa simple o doble con papas, extras cobrados aparte. Se aplica desde **Degustaciones · ver cupos** dentro de la hamburguesa; no cambia los precios normales del catálogo. Reglas, permisos y ciclo de cupos en [Degustaciones de Muérdeme por asesor](MUERDEME_TASTING_CAMPAIGN_2026-12-02.md).

### Carga inicial

- Ocho entradas: cinco hamburguesas, dos extras y unas papas; 23 variantes físicas explícitamente sin inventario.
- Seis adaptadores internos: papas `229`, Muérdeme `230`, Cheeseburger `231`, Oklahoma `232`, Big Tasty `233`, Pork Style `234`. Conservan `is_active=false` para impedir venderlos sin configurar y con precio genérico cero; el control de ventas de la marca habilita su venta por el configurador. No activarlos individualmente. Los extras son referencias internas del configurador, no partidas de venta sueltas.
- Carga mediante `admin_muerdeme_menu_save_v2` y `admin_muerdeme_inventory_recipe_save_v1`, con el administrador autorizado y nota de auditoría. Primero se ejecutó una transacción revertida; después se confirmó la carga real.
- Verificadas en servidor 41 cotizaciones: las 21 variantes vendibles, más las 20 variantes de hamburguesa con ambos extras. Todas las vistas previas físicas quedaron listas con cero líneas de consumo.
- Los productos VIVO y las tablas de ítems/movimientos de inventario conservaron su contenido durante la carga. No se crearon órdenes ni certificados de consumo. `sales_enabled=false` se conservó.
- `npm run test:brands`: 180 pruebas aprobadas. `npm run build` y revisión de estilo de los archivos de implementación aprobados.

El manifiesto está en `scripts/data/muerdeme-menu-20261202.ts`. El generador `scripts/prepare-muerdeme-menu-20261202.ts` solo produce SQL, no se conecta al servidor; por defecto termina en `ROLLBACK`. Rechaza un catálogo que ya tenga entradas para evitar duplicar esta carga. Los cambios posteriores deben realizarse mediante revisiones del catálogo existente.
