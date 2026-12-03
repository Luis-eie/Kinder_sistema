const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { sql, poolPromise } = require('./db');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Asegurar carpeta base de expedientes locales
const BASE_UPLOADS = path.join(__dirname, 'uploads');
if (!fs.existsSync(BASE_UPLOADS)) {
    fs.mkdirSync(BASE_UPLOADS, { recursive: true });
}

// Exponer /uploads para consultar/abrir archivos de expedientes localmente desde el navegador
app.use('/uploads', express.static(BASE_UPLOADS));

// Configuración de Multer para crear subcarpetas automáticas por tipo e ID
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        const tipo = req.params.tipo === 'maestros' ? 'maestros' : 'alumnos';
        const id = String(req.params.id || 'general').replace(/[^a-zA-Z0-9_-]/g, '');
        const carpetaDestino = path.join(BASE_UPLOADS, tipo, id);
        fs.mkdirSync(carpetaDestino, { recursive: true });
        cb(null, carpetaDestino);
    },
    filename: (req, file, cb) => {
        const nombreLimpio = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
        cb(null, `${Date.now()}_${nombreLimpio}`);
    }
});

const upload = multer({
    storage,
    limits: { fileSize: 15 * 1024 * 1024 }, // 15 MB por archivo
    fileFilter: (req, file, cb) => {
        const permitidos = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
        if (permitidos.includes(file.mimetype)) {
            cb(null, true);
        } else {
            cb(new Error('Solo se permiten archivos PDF o imágenes (JPG, PNG, WEBP).'));
        }
    }
});

// --- PARTE 1: LOGIN ---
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

// --- PARTE 1 & 3: CAPTURAR, CONSULTAR Y MODIFICAR ALUMNOS + PADRES ---
app.post('/api/alumnos', async (req, res) => {
    const {
        rol,
        padreNombre, padreCorreo, padreTelefono,
        alumnoNombre, alumnoCurp, actaNacimiento, rutaExpediente
    } = req.body;

    if (rol !== 'Directora') {
        return res.status(403).json({ ok: false, mensaje: 'Acceso denegado: Solo la Directora puede registrar alumnos.' });
    }

    try {
        const pool = await poolPromise;
        const transaction = new sql.Transaction(pool);
        await transaction.begin();

        try {
            const padreReq = new sql.Request(transaction);
            const padreRes = await padreReq
                .input('nombrePadre', sql.VarChar, padreNombre)
                .input('correo', sql.VarChar, padreCorreo || '')
                .input('telefono', sql.VarChar, padreTelefono)
                .query(`
                    INSERT INTO Padres (Nombre_Completo, Correo, Telefono)
                    OUTPUT INSERTED.ID_Padres
                    VALUES (@nombrePadre, @correo, @telefono)
                `);

            const idPadre = padreRes.recordset[0].ID_Padres;

            const alumnoReq = new sql.Request(transaction);
            const alumnoRes = await alumnoReq
                .input('idPadre', sql.Int, idPadre)
                .input('nombreAlumno', sql.VarChar, alumnoNombre)
                .input('curp', sql.VarChar, alumnoCurp.toUpperCase())
                .input('acta', sql.VarChar, actaNacimiento || 'Pendiente')
                .input('rutaExp', sql.VarChar, rutaExpediente || '')
                .query(`
                    INSERT INTO Alumnos (ID_Padre, Nombre_Completo, Curp, Acta_Nacimiento, Ruta_Expediente)
                    OUTPUT INSERTED.ID_Alumno
                    VALUES (@idPadre, @nombreAlumno, @curp, @acta, @rutaExp)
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
        res.status(500).json({ ok: false, mensaje: 'Error al guardar alumno', error: error.message });
    }
});

app.get('/api/alumnos', async (req, res) => {
    const buscar = (req.query.buscar || '').trim();
    try {
        const pool = await poolPromise;
        const request = pool.request().input('buscar', sql.VarChar, `%${buscar}%`);
        const result = await request.query(`
            SELECT
                a.ID_Alumno, a.ID_Padre, a.Nombre_Completo, a.Curp,
                a.Acta_Nacimiento, a.Ruta_Expediente, a.Fecha_Registro,
                p.Nombre_Completo AS Nombre_Padre, p.Correo AS Correo_Padre, p.Telefono AS Telefono_Padre
            FROM Alumnos a
            INNER JOIN Padres p ON a.ID_Padre = p.ID_Padres
            WHERE a.Nombre_Completo LIKE @buscar
               OR a.Curp LIKE @buscar
               OR p.Nombre_Completo LIKE @buscar
            ORDER BY a.ID_Alumno DESC
        `);
        res.json({ ok: true, alumnos: result.recordset });
    } catch (error) {
        res.status(500).json({ ok: false, mensaje: 'Error al consultar alumnos', error: error.message });
    }
});

app.put('/api/alumnos/:id', async (req, res) => {
    const idAlumno = parseInt(req.params.id, 10);
    const {
        rol, idPadre,
        alumnoNombre, alumnoCurp, actaNacimiento, rutaExpediente,
        padreNombre, padreCorreo, padreTelefono
    } = req.body;

    if (rol !== 'Directora') {
        return res.status(403).json({ ok: false, mensaje: 'Acceso denegado: Solo la Directora puede modificar expedientes.' });
    }

    try {
        const pool = await poolPromise;
        const transaction = new sql.Transaction(pool);
        await transaction.begin();

        try {
            await new sql.Request(transaction)
                .input('idPadre', sql.Int, idPadre)
                .input('padreNombre', sql.VarChar, padreNombre)
                .input('padreCorreo', sql.VarChar, padreCorreo || '')
                .input('padreTelefono', sql.VarChar, padreTelefono)
                .query(`
                    UPDATE Padres
                    SET Nombre_Completo = @padreNombre,
                        Correo = @padreCorreo,
                        Telefono = @padreTelefono
                    WHERE ID_Padres = @idPadre
                `);

            await new sql.Request(transaction)
                .input('idAlumno', sql.Int, idAlumno)
                .input('alumnoNombre', sql.VarChar, alumnoNombre)
                .input('curp', sql.VarChar, alumnoCurp.toUpperCase())
                .input('acta', sql.VarChar, actaNacimiento || '')
                .input('rutaExp', sql.VarChar, rutaExpediente || '')
                .query(`
                    UPDATE Alumnos
                    SET Nombre_Completo = @alumnoNombre,
                        Curp = @curp,
                        Acta_Nacimiento = @acta,
                        Ruta_Expediente = @rutaExp
                    WHERE ID_Alumno = @idAlumno
                `);

            await transaction.commit();
            res.json({ ok: true, mensaje: 'Expediente del alumno actualizado correctamente' });
        } catch (err) {
            await transaction.rollback();
            throw err;
        }
    } catch (error) {
        res.status(500).json({ ok: false, mensaje: 'Error al actualizar alumno', error: error.message });
    }
});

// --- PARTE 2 & 3: PAGOS (REGISTRO Y CONSULTA CON FILTROS) ---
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

app.get('/api/pagos', async (req, res) => {
    const buscar = (req.query.buscar || '').trim();
    const servicio = (req.query.servicio || '').trim();
    const metodo = (req.query.metodo || '').trim();
    const fechaDesde = (req.query.desde || '').trim();
    const fechaHasta = (req.query.hasta || '').trim();

    try {
        const pool = await poolPromise;
        const request = pool.request()
            .input('buscar', sql.VarChar, `%${buscar}%`)
            .input('servicio', sql.VarChar, servicio)
            .input('metodo', sql.VarChar, metodo)
            .input('desde', sql.VarChar, fechaDesde)
            .input('hasta', sql.VarChar, fechaHasta);

        const result = await request.query(`
            SELECT
                p.ID_Pago, p.ID_Alumno, p.Concepto, p.Metodo_Pago, p.Servicio, p.Monto, p.Fecha,
                a.Nombre_Completo AS Nombre_Alumno, a.Curp
            FROM Pagos p
            INNER JOIN Alumnos a ON p.ID_Alumno = a.ID_Alumno
            WHERE (@buscar = '%%' OR a.Nombre_Completo LIKE @buscar OR p.Concepto LIKE @buscar OR CAST(p.ID_Pago AS VARCHAR) LIKE @buscar)
              AND (@servicio = '' OR p.Servicio LIKE '%' + @servicio + '%')
              AND (@metodo = '' OR p.Metodo_Pago = @metodo)
              AND (@desde = '' OR CAST(p.Fecha AS DATE) >= CAST(@desde AS DATE))
              AND (@hasta = '' OR CAST(p.Fecha AS DATE) <= CAST(@hasta AS DATE))
            ORDER BY p.Fecha DESC, p.ID_Pago DESC
        `);

        res.json({ ok: true, pagos: result.recordset });
    } catch (error) {
        res.status(500).json({ ok: false, mensaje: 'Error al consultar pagos', error: error.message });
    }
});

// --- PARTE 2, 3 & 4: MAESTROS (CAPTURA, CONSULTA Y MODIFICACIÓN) ---
app.post('/api/maestros', async (req, res) => {
    const {
        rol, nombreCompleto, certificadoEstudios, rfc,
        domicilio, curp, telefono, correo, rutaExpediente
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
            .input('correo', sql.VarChar, correo || '')
            .input('rutaExp', sql.VarChar, rutaExpediente || '')
            .query(`
                INSERT INTO Maestros (Nombre_Completo, Certificado_Estudios, RFC, Domicilio, Curp, Telefono, Correo, Ruta_Expediente)
                OUTPUT INSERTED.ID_Maestros
                VALUES (@nombreCompleto, @certificadoEstudios, @rfc, @domicilio, @curp, @telefono, @correo, @rutaExp)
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

app.get('/api/maestros', async (req, res) => {
    const buscar = (req.query.buscar || '').trim();
    try {
        const pool = await poolPromise;
        const result = await pool.request()
            .input('buscar', sql.VarChar, `%${buscar}%`)
            .query(`
                SELECT
                    ID_Maestros, Nombre_Completo, Certificado_Estudios, RFC,
                    Domicilio, Curp, Telefono, Correo, Ruta_Expediente
                FROM Maestros
                WHERE Nombre_Completo LIKE @buscar
                   OR RFC LIKE @buscar
                   OR Curp LIKE @buscar
                ORDER BY ID_Maestros DESC
            `);
        res.json({ ok: true, maestros: result.recordset });
    } catch (error) {
        res.status(500).json({ ok: false, mensaje: 'Error al consultar maestros', error: error.message });
    }
});

app.put('/api/maestros/:id', async (req, res) => {
    const idMaestro = parseInt(req.params.id, 10);
    const {
        rol, nombreCompleto, certificadoEstudios, rfc,
        domicilio, curp, telefono, correo, rutaExpediente
    } = req.body;

    if (rol !== 'Directora') {
        return res.status(403).json({ ok: false, mensaje: 'Acceso denegado: Solo la Directora puede modificar maestros.' });
    }

    try {
        const pool = await poolPromise;
        await pool.request()
            .input('idMaestro', sql.Int, idMaestro)
            .input('nombreCompleto', sql.VarChar, nombreCompleto)
            .input('certificadoEstudios', sql.VarChar, certificadoEstudios || '')
            .input('rfc', sql.VarChar, rfc.toUpperCase())
            .input('domicilio', sql.VarChar, domicilio)
            .input('curp', sql.VarChar, curp.toUpperCase())
            .input('telefono', sql.VarChar, telefono)
            .input('correo', sql.VarChar, correo || '')
            .input('rutaExp', sql.VarChar, rutaExpediente || '')
            .query(`
                UPDATE Maestros
                SET Nombre_Completo = @nombreCompleto,
                    Certificado_Estudios = @certificadoEstudios,
                    RFC = @rfc,
                    Domicilio = @domicilio,
                    Curp = @curp,
                    Telefono = @telefono,
                    Correo = @correo,
                    Ruta_Expediente = @rutaExp
                WHERE ID_Maestros = @idMaestro
            `);

        res.json({ ok: true, mensaje: 'Datos del maestro actualizados correctamente' });
    } catch (error) {
        res.status(500).json({ ok: false, mensaje: 'Error al actualizar maestro', error: error.message });
    }
});

// --- PARTE 4: SUBIDA LOCAL DE EXPEDIENTES (FOTO/PDF) Y GUARDADO DE RUTA ---
app.post('/api/expedientes/:tipo/:id', upload.single('archivo'), async (req, res) => {
    const tipo = req.params.tipo === 'maestros' ? 'maestros' : 'alumnos';
    const id = parseInt(req.params.id, 10);
    const campoDestino = req.body.campo || 'Ruta_Expediente'; // 'Acta_Nacimiento' o 'Ruta_Expediente'
    const rol = req.body.rol;

    if (rol !== 'Directora') {
        return res.status(403).json({ ok: false, mensaje: 'Solo la Directora puede subir archivos a expedientes.' });
    }
    if (!req.file) {
        return res.status(400).json({ ok: false, mensaje: 'No se recibió ningún archivo PDF o imagen.' });
    }

    // Ruta relativa dentro de la carpeta generada por el programa
    const rutaRelativa = path.posix.join('uploads', tipo, String(id), req.file.filename);
    const rutaAbsolutaLocal = req.file.path;

    try {
        const pool = await poolPromise;
        if (tipo === 'alumnos') {
            const columna = campoDestino === 'Acta_Nacimiento' ? 'Acta_Nacimiento' : 'Ruta_Expediente';
            await pool.request()
                .input('id', sql.Int, id)
                .input('ruta', sql.VarChar, rutaRelativa)
                .query(`UPDATE Alumnos SET ${columna} = @ruta WHERE ID_Alumno = @id`);
        } else {
            const columna = campoDestino === 'Certificado_Estudios' ? 'Certificado_Estudios' : 'Ruta_Expediente';
            await pool.request()
                .input('id', sql.Int, id)
                .input('ruta', sql.VarChar, rutaRelativa)
                .query(`UPDATE Maestros SET ${columna} = @ruta WHERE ID_Maestros = @id`);
        }

        res.json({
            ok: true,
            mensaje: 'Archivo guardado en carpeta local y ruta registrada en SQL Server',
            rutaRelativa,
            rutaAbsolutaLocal,
            urlLocal: `/${rutaRelativa}`
        });
    } catch (error) {
        res.status(500).json({ ok: false, mensaje: 'Error al guardar ruta en SQL Server', error: error.message });
    }
});

// --- PARTE 4: NÓMINA ---
app.get('/api/nomina', async (req, res) => {
    try {
        const pool = await poolPromise;
        const result = await pool.request().query(`
            SELECT
                n.ID_Nomina, n.ID_Maestros, n.Periodo, n.Salario_Base,
                n.Bonos, n.Deducciones, n.Total_Pagado, n.Fecha_Pago,
                m.Nombre_Completo AS Nombre_Maestro, m.RFC
            FROM Nomina n
            INNER JOIN Maestros m ON n.ID_Maestros = m.ID_Maestros
            ORDER BY n.ID_Nomina DESC
        `);
        res.json({ ok: true, nomina: result.recordset });
    } catch (error) {
        res.status(500).json({ ok: false, mensaje: 'Error al consultar nómina', error: error.message });
    }
});

app.post('/api/nomina', async (req, res) => {
    const { rol, idMaestro, periodo, salarioBase, bonos, deducciones } = req.body;

    if (rol !== 'Directora') {
        return res.status(403).json({ ok: false, mensaje: 'Acceso denegado: Solo la Directora puede registrar nómina.' });
    }

    const base = parseFloat(salarioBase || 0);
    const bono = parseFloat(bonos || 0);
    const ded = parseFloat(deducciones || 0);
    const total = base + bono - ded;

    try {
        const pool = await poolPromise;
        const result = await pool.request()
            .input('idMaestro', sql.Int, idMaestro)
            .input('periodo', sql.VarChar, periodo)
            .input('salarioBase', sql.Decimal(10, 2), base)
            .input('bonos', sql.Decimal(10, 2), bono)
            .input('deducciones', sql.Decimal(10, 2), ded)
            .input('totalPagado', sql.Decimal(10, 2), total)
            .query(`
                INSERT INTO Nomina (ID_Maestros, Periodo, Salario_Base, Bonos, Deducciones, Total_Pagado)
                OUTPUT INSERTED.ID_Nomina, INSERTED.Total_Pagado, INSERTED.Fecha_Pago
                VALUES (@idMaestro, @periodo, @salarioBase, @bonos, @deducciones, @totalPagado)
            `);

        res.json({
            ok: true,
            mensaje: 'Registro de nómina guardado correctamente',
            nomina: result.recordset[0]
        });
    } catch (error) {
        res.status(500).json({ ok: false, mensaje: 'Error al guardar nómina', error: error.message });
    }
});

// --- PARTE 5: CALENDARIO ESCOLAR ---
app.get('/api/eventos', async (req, res) => {
    const mes = (req.query.mes || '').trim(); // Formato YYYY-MM opcional
    try {
        const pool = await poolPromise;
        const request = pool.request().input('mes', sql.VarChar, mes);
        const result = await request.query(`
            SELECT ID_Evento, Titulo, Descripcion, Fecha_Evento, Tipo
            FROM EventosCalendario
            WHERE (@mes = '' OR CONVERT(VARCHAR(7), Fecha_Evento, 120) = @mes)
            ORDER BY Fecha_Evento ASC, ID_Evento ASC
        `);
        res.json({ ok: true, eventos: result.recordset });
    } catch (error) {
        res.status(500).json({ ok: false, mensaje: 'Error al consultar eventos', error: error.message });
    }
});

app.post('/api/eventos', async (req, res) => {
    const { rol, titulo, descripcion, fechaEvento, tipo } = req.body;

    if (rol !== 'Directora') {
        return res.status(403).json({ ok: false, mensaje: 'Acceso denegado: Solo la Directora puede agregar eventos.' });
    }

    try {
        const pool = await poolPromise;
        const result = await pool.request()
            .input('titulo', sql.VarChar, titulo)
            .input('descripcion', sql.VarChar, descripcion || '')
            .input('fechaEvento', sql.Date, fechaEvento)
            .input('tipo', sql.VarChar, tipo || 'General')
            .query(`
                INSERT INTO EventosCalendario (Titulo, Descripcion, Fecha_Evento, Tipo)
                OUTPUT INSERTED.ID_Evento
                VALUES (@titulo, @descripcion, @fechaEvento, @tipo)
            `);

        res.json({
            ok: true,
            mensaje: 'Evento agregado al calendario escolar',
            idEvento: result.recordset[0].ID_Evento
        });
    } catch (error) {
        res.status(500).json({ ok: false, mensaje: 'Error al agregar evento', error: error.message });
    }
});

const PORT = 3000;
app.listen(PORT, () => {
    console.log(`Servidor corriendo en http://localhost:${PORT}`);
});