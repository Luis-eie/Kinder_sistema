const express = require('express');
const cors = require('cors');
const path = require('path');
const { sql, poolPromise } = require('./db');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// --- ENDPOINT: INICIO DE SESIÓN ---
app.post('/api/login', async (req, res) => {
    const { username, password } = req.body;
    try {
        const pool = await poolPromise;
        const result = await pool.request()
            .input('username', sql.VarChar, username)
            .input('password', sql.VarChar, password)
            .query('SELECT ID_Usuario, Username, Rol, Nombre FROM Usuarios WHERE Username = @username AND PasswordHash = @password');

        if (result.recordset.length > 0) {
            res.json({ ok: true, usuario: result.recordset[0] });
        } else {
            res.status(401).json({ ok: false, mensaje: 'Usuario o contraseña incorrectos' });
        }
    } catch (error) {
        res.status(500).json({ ok: false, mensaje: 'Error en el servidor', error: error.message });
    }
});

// --- ENDPOINT: CAPTURAR PADRE Y ALUMNO ---
app.post('/api/alumnos', async (req, res) => {
    const {
        rol,
        padreNombre, padreCorreo, padreTelefono,
        alumnoNombre, alumnoCurp, actaNacimiento
    } = req.body;

    // Validación de rol en backend: Solo la Directora puede registrar/modificar
    if (rol !== 'Directora') {
        return res.status(403).json({ ok: false, mensaje: 'Acceso denegado: Solo la Directora puede registrar alumnos.' });
    }

    try {
        const pool = await poolPromise;
        const transaction = new sql.Transaction(pool);
        await transaction.begin();

        try {
            // 1. Insertar Padre y obtener su ID_Padres
            const padreReq = new sql.Request(transaction);
            const padreRes = await padreReq
                .input('nombrePadre', sql.VarChar, padreNombre)
                .input('correo', sql.VarChar, padreCorreo)
                .input('telefono', sql.VarChar, padreTelefono)
                .query(`
                    INSERT INTO Padres (Nombre_Completo, Correo, Telefono)
                    OUTPUT INSERTED.ID_Padres
                    VALUES (@nombrePadre, @correo, @telefono)
                `);

            const idPadre = padreRes.recordset[0].ID_Padres;

            // 2. Insertar Alumno vinculado al ID_Padre
            const alumnoReq = new sql.Request(transaction);
            const alumnoRes = await alumnoReq
                .input('idPadre', sql.Int, idPadre)
                .input('nombreAlumno', sql.VarChar, alumnoNombre)
                .input('curp', sql.VarChar, alumnoCurp.toUpperCase())
                .input('acta', sql.VarChar, actaNacimiento || 'Pendiente')
                .query(`
                    INSERT INTO Alumnos (ID_Padre, Nombre_Completo, Curp, Acta_Nacimiento)
                    OUTPUT INSERTED.ID_Alumno
                    VALUES (@idPadre, @nombreAlumno, @curp, @acta)
                `);

            await transaction.commit();
            res.json({
                ok: true,
                mensaje: 'Alumno y tutor registrados correctamente',
                idAlumno: alumnoRes.recordset[0].ID_Alumno
            });
        } catch (err) {
            await transaction.rollback();
            throw err;
        }
    } catch (error) {
        res.status(500).json({ ok: false, mensaje: 'Error al guardar en SQL Server', error: error.message });
    }
});
// --- ENDPOINT: LISTAR ALUMNOS PARA SELECTOR DE PAGOS ---
app.get('/api/alumnos-lista', async (req, res) => {
    try {
        const pool = await poolPromise;
        const result = await pool.request()
            .query('SELECT ID_Alumno, Nombre_Completo, Curp FROM Alumnos ORDER BY Nombre_Completo ASC');
        res.json({ ok: true, alumnos: result.recordset });
    } catch (error) {
        res.status(500).json({ ok: false, mensaje: 'Error al consultar alumnos', error: error.message });
    }
});

// --- ENDPOINT: REGISTRAR PAGO ---
app.post('/api/pagos', async (req, res) => {
    const { rol, idAlumno, concepto, metodoPago, servicio, monto } = req.body;

    if (rol !== 'Directora') {
        return res.status(403).json({ ok: false, mensaje: 'Acceso denegado: Solo la Directora puede registrar pagos.' });
    }

    try {
        const pool = await poolPromise;
        const result = await pool.request()
            .input('idAlumno', sql.Int, idAlumno)
            .input('concepto', sql.VarChar, concepto)
            .input('metodoPago', sql.VarChar, metodoPago)
            .input('servicio', sql.VarChar, servicio)
            .input('monto', sql.Decimal(10, 2), monto)
            .query(`
                INSERT INTO Pagos (ID_Alumno, Concepto, Metodo_Pago, Servicio, Monto)
                OUTPUT INSERTED.ID_Pago, INSERTED.Fecha
                VALUES (@idAlumno, @concepto, @metodoPago, @servicio, @monto)
            `);

        res.json({
            ok: true,
            mensaje: 'Pago registrado correctamente',
            pago: result.recordset[0]
        });
    } catch (error) {
        res.status(500).json({ ok: false, mensaje: 'Error al registrar pago', error: error.message });
    }
});

// --- ENDPOINT: CAPTURAR MAESTRO ---
app.post('/api/maestros', async (req, res) => {
    const {
        rol,
        nombreCompleto,
        certificadoEstudios,
        rfc,
        domicilio,
        curp,
        telefono,
        correo
    } = req.body;

    if (rol !== 'Directora') {
        return res.status(403).json({ ok: false, mensaje: 'Acceso denegado: Solo la Directora puede registrar maestros.' });
    }

    try {
        const pool = await poolPromise;
        const result = await pool.request()
            .input('nombreCompleto', sql.VarChar, nombreCompleto)
            .input('certificadoEstudios', sql.VarChar, certificadoEstudios || 'Pendiente')
            .input('rfc', sql.VarChar, rfc.toUpperCase())
            .input('domicilio', sql.VarChar, domicilio)
            .input('curp', sql.VarChar, curp.toUpperCase())
            .input('telefono', sql.VarChar, telefono)
            .input('correo', sql.VarChar, correo)
            .query(`
                INSERT INTO Maestros (Nombre_Completo, Certificado_Estudios, RFC, Domicilio, Curp, Telefono, Correo)
                OUTPUT INSERTED.ID_Maestros
                VALUES (@nombreCompleto, @certificadoEstudios, @rfc, @domicilio, @curp, @telefono, @correo)
            `);

        res.json({
            ok: true,
            mensaje: 'Maestro registrado correctamente',
            idMaestro: result.recordset[0].ID_Maestros
        });
    } catch (error) {
        res.status(500).json({ ok: false, mensaje: 'Error al registrar maestro', error: error.message });
    }
});
const PORT = 3000;
app.listen(PORT, () => {
    console.log(`Servidor corriendo en http://localhost:${PORT}`);
});
//node server.js