import elasticsearch from '@/assets/svg/elasticsearch.svg';
import opensearch from '@/assets/svg/db-opensearch.svg';
import easysearch from '@/assets/svg/easysearch.svg';
import dynamodb from '@/assets/svg/dynamoDB.svg';
import mongodb from '@/assets/svg/mongodb.svg';

const icons: Record<string, typeof elasticsearch> = {
  ELASTICSEARCH: elasticsearch,
  OPENSEARCH: opensearch,
  EASYSEARCH: easysearch,
  DYNAMODB: dynamodb,
  MONGODB: mongodb,
};
export const getDbIcon = (type?: string) => icons[type?.toUpperCase() ?? ''] ?? elasticsearch;
export { default as ConnectionStrip } from './ConnectionStrip.vue';
export { default as SearchMode } from './SearchMode.vue';
export { default as NavigationButton } from './NavigationButton.vue';
