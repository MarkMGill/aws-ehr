import { DataTypes, type QueryInterface } from 'sequelize';

/**
 * A migration changes PostgreSQL, not AWS resources. Run db:migrate to apply this
 * once; Umzug records completion in SequelizeMeta. The S3 bucket is created by
 * Terraform separately. A transaction keeps these schema changes all-or-nothing.
 */
export async function up({ context: query }: { context: QueryInterface }) {
  await query.sequelize.transaction(async (transaction) => {
    // Old rows describe sample filenames, not real uploaded objects.
    await query.addColumn('documents', 'status', { type: DataTypes.TEXT, allowNull: false, defaultValue: 'sample' }, { transaction });
    await query.addColumn('documents', 'content_type', { type: DataTypes.TEXT, allowNull: true }, { transaction });
    await query.addColumn('documents', 'size_bytes', { type: DataTypes.INTEGER, allowNull: true }, { transaction });
    // Save the storage location used for each upload. Later changes to the default
    // bucket must not redirect an existing document to a different location.
    await query.addColumn('documents', 'storage_bucket', { type: DataTypes.TEXT, allowNull: true }, { transaction });
    // Pin the exact verified object version so a reused upload form cannot change
    // what a ready document downloads. This differs from an object's ETag/hash.
    await query.addColumn('documents', 's3_version_id', { type: DataTypes.TEXT, allowNull: true }, { transaction });
    await query.addColumn('documents', 'upload_expires_at', { type: DataTypes.DATE, allowNull: true }, { transaction });
    await query.addColumn('documents', 'uploaded_by', {
      type: DataTypes.TEXT, allowNull: true, references: { model: 'users', key: 'id' },
    }, { transaction });
    // Chart filtering and newest-first ordering are the common document-list query.
    await query.addIndex('documents', ['patient_id', 'uploaded_at'], { name: 'documents_patient_uploaded', transaction });
  });
}

// Dropping these columns could lose links to real files. Rollback requires a
// reviewed forward migration rather than automatically discarding that metadata.
export async function down() {
  throw new Error('Document upload metadata must be retained. Use a reviewed forward migration.');
}
