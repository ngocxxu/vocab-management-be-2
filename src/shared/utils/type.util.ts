export interface TemplateData {
    [key: string]: string | number;
}

export interface IResponse<T> {
    items: T;
    message?: string;
    statusCode?: number;
}
