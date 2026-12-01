const sql = require('mssql');

const dbConfig = {
    user: 'sa',                  // Tu usuario SQL
    password: 'Sql2025.',   // Tu contraseña SQL
    server: 'DESKTOP-9LJIQCU',         // o '127.0.0.1'
    database: 'KinderDB',
    options: {
        // Si usas instancia con nombre (ej. SQLEXPRESS), descomenta la línea de abajo y borra 'port':
        //instanceName: 'SRVDISTRIBUTOR',
        port: 1433,
        encrypt: false,
        trustServerCertificate: true
    }
};

const poolPromise = new sql.ConnectionPool(dbConfig)
    .connect()
    .then(pool => {
        console.log('Conectado exitosamente a SQL Server (KinderDB)');
        return pool;
    })
    .catch(err => {
        console.error('Error de conexión a SQL Server:', err);
        throw err;
    });

module.exports = { sql, poolPromise };