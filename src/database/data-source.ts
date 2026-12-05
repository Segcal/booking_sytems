import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { InitialSchema1796342400000 } from './migrations/1796342400000-initial-schema';

export default new DataSource({
  type: 'postgres',
  url: process.env.DATABASE_URL,
  synchronize: false,
  entities: [],
  migrations: [InitialSchema1796342400000],
});
