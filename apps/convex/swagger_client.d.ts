declare module 'swagger-client' {
  const Swagger: {
    execute(options: Record<string, unknown>): Promise<{ body: unknown }>;
  };
  export default Swagger;
}
