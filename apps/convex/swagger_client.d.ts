declare module 'swagger-client' {
  const Swagger: {
    (options: Record<string, unknown>): Promise<unknown>;
    execute(options: Record<string, unknown>): Promise<{ body: unknown }>;
  };
  export default Swagger;
}
