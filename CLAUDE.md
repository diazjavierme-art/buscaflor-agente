# Normas de este repositorio

**Este repositorio es público: todo lo que se sube lo puede ver y copiar cualquiera, también el historial y los mensajes de los cambios.**

- Antes del primer cambio en cada copia: `git config core.hooksPath .githooks`. Así se revisan claves y datos personales antes de guardar.
- Nunca escribas en el código, en los comentarios, en los mensajes de los cambios ni en los títulos: claves, contraseñas, PIN, NIF, teléfonos, cuentas bancarias o nombres de clientes. Esos datos van en Firebase.
- Si una tarea necesita un dato así (por ejemplo, el NIF de un cliente), léelo de Firebase al ejecutarse.
- No te saltes el control con `--no-verify`. Si es un falso positivo, añade `dato-ok` en esa línea y díselo a Javier.
- Si algo ya se ha subido, dalo por público: avisa a Javier y cambia la clave. Borrarlo en otro cambio no lo quita del historial.
- Ninguna base de datos con acceso abierto: toda lectura y escritura exige haber iniciado sesión.
