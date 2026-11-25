import { DataTypes, Model, type CreationOptional, type InferAttributes, type InferCreationAttributes } from 'sequelize';
import { sequelize } from '../sequelize.js';

/**
 * This model represents metadata, not file contents. Sequelize maps camelCase
 * properties to the existing snake_case PostgreSQL columns using field below.
 * sample = seed-only filename, pending = reserved upload, ready = verified file.
 * Model definitions describe queries; only migrations change the actual schema.
 */
export class Document extends Model<InferAttributes<Document>, InferCreationAttributes<Document>> {
  declare id: string;
  declare patientId: string | null;
  declare name: string;
  declare category: string;
  declare s3Key: string;
  declare uploadedAt: CreationOptional<Date>;
  declare status: CreationOptional<'sample' | 'pending' | 'ready'>;
  declare contentType: string | null;
  declare sizeBytes: number | null;
  // Keep bucket + key + version together to locate an immutable uploaded version.
  declare storageBucket: string | null;
  declare s3VersionId: string | null;
  // This confirmation deadline is longer than the signed form's upload lifetime.
  declare uploadExpiresAt: Date | null;
  declare uploadedBy: string | null;
}

Document.init({
  id: { type: DataTypes.TEXT, allowNull: false, primaryKey: true },
  patientId: { type: DataTypes.TEXT, allowNull: true, field: 'patient_id', references: { model: 'patients', key: 'id' } },
  name: { type: DataTypes.TEXT, allowNull: false },
  category: { type: DataTypes.TEXT, allowNull: false },
  s3Key: { type: DataTypes.TEXT, allowNull: false, field: 's3_key' },
  uploadedAt: { type: DataTypes.DATE, allowNull: true, field: 'uploaded_at', defaultValue: DataTypes.NOW },
  status: { type: DataTypes.TEXT, allowNull: false, defaultValue: 'sample' },
  contentType: { type: DataTypes.TEXT, allowNull: true, field: 'content_type' },
  sizeBytes: { type: DataTypes.INTEGER, allowNull: true, field: 'size_bytes' },
  storageBucket: { type: DataTypes.TEXT, allowNull: true, field: 'storage_bucket' },
  s3VersionId: { type: DataTypes.TEXT, allowNull: true, field: 's3_version_id' },
  uploadExpiresAt: { type: DataTypes.DATE, allowNull: true, field: 'upload_expires_at' },
  uploadedBy: { type: DataTypes.TEXT, allowNull: true, field: 'uploaded_by', references: { model: 'users', key: 'id' } },
}, { sequelize, tableName: 'documents', modelName: 'Document' });
